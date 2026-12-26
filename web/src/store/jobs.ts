/** 生图任务：提交、进度、结果 */
import { lookOf, templateOf } from '../content/library'
import { RATIO_SIZE } from '../art'
import { canResize, MODE_NAME, modesOf, needsImage, sharedModelOf } from '../content/sharedModels'
import { TOOLS } from '../content/tools'
import { REF_SLOT } from '../content/workflows'
import * as api from '../lib/api'
import { assetIdOf, storeMask, uploadImage, uploadingCards } from '../lib/files'
import { uid } from '../lib/format'
import { notify, setNotify } from '../lib/notify'
import { downText, isActive } from '../lib/gpu'
import { reasonOf } from '../lib/http'
import { readMask, featherValue } from '../lib/mask'
import { enabledModels, imageModelOf } from '../lib/models'
import { paramsToSend } from '../lib/params'
import { freeRefName, labelOf, refsIn, splitPrompt } from '../lib/refs'
import type { CanvasDoc, CanvasNode, GenNode, GenResult, ImageSource, Job, Ratio, RefNode, TemplateCard, UserId, Wait } from '../types'
import { addNode, drawFromWords, focusNode, openCanvas, patchCanvas, patchNode, reveal, spotRight } from './canvas'
import { activeCanvas, NO_GPU_INFO, realId, useStudio } from './studio'
import { ensureCanvas } from './sync'
import { loadShelf } from './library'
import { openDialog, openSettings, patchSpace, toast } from './ui'

const set = useStudio.setState
const get = useStudio.getState

export function fullPrompt(_doc: CanvasDoc, node: GenNode) {
  return node.prompt.trim()
}

/** 这张生图卡连着的参考图。只有描述里 @ 到的才会真正送去画。 */
export function linkedRefs(doc: CanvasDoc, nodeId: string) {
  return doc.edges.filter((e) => e.to === nodeId).flatMap((e) => {
    const n = doc.nodes.find((x) => x.id === e.from)
    return n?.type === 'ref' && n.image ? [n] : []
  })
}

/** 放大、抠图要处理的图：连着的参考图，或者前一张卡正显示的成图 */
export function toolInputs(doc: CanvasDoc, nodeId: string) {
  return doc.edges.filter((e) => e.to === nodeId).flatMap((e): { name: string; image: ImageSource; ref?: RefNode }[] => {
    const n = doc.nodes.find((x) => x.id === e.from)
    if (n?.type === 'gen') return n.result ? [{ name: lookOf(n).name, image: { kind: 'remote' as const, url: n.result.url } }] : []
    return n?.type === 'ref' && n.image ? [{ name: n.name, image: n.image, ref: n }] : []
  })
}

/** 描述里 @ 到、并且连着的参考图，按在句子里出现的先后排 */
export function usedRefs(doc: CanvasDoc, node: GenNode) {
  const linked = new Map(linkedRefs(doc, node.id).map((r) => [r.id, r]))
  const ids = splitPrompt(node.prompt, refsIn(doc)).flatMap((p) => (typeof p === 'string' ? [] : [p.id]))
  return [...new Set(ids)].flatMap((id) => linked.get(id) ?? [])
}

/** 描述里 @ 到的参考图卡，不管有没有放图、连没连上 */
export const mentioned = (doc: CanvasDoc, node: GenNode) => new Set(splitPrompt(node.prompt, refsIn(doc)).flatMap((p) => (typeof p === 'string' ? [] : [p.id])))

/** 存成模板时留下的设定。参考图不存，在描述里给它留个位置 */
export function templateCardOf(doc: CanvasDoc, node: GenNode): TemplateCard {
  const linked = new Set(linkedRefs(doc, node.id).map((r) => r.id))
  const pieces = splitPrompt(node.prompt.trim(), refsIn(doc))
  const slot = pieces.findIndex((p) => typeof p !== 'string' && linked.has(p.id))
  const template = node.source === 'shared' ? templateOf(node.templateId) : undefined
  const needsRef = needsImage(node.mode) || !!template?.needsRef || (node.mode !== 't2i' && slot >= 0)
  return {
    styleId: node.styleId, templateId: template?.id, source: node.source === 'shared' ? 'shared' : node.imageModelKey || node.source, mode: node.mode, ratio: node.ratio, outRatio: node.outRatio, params: node.params, needsRef,
    prompt: pieces.map((p, i) => (typeof p === 'string' ? p : needsRef && i === slot ? REF_SLOT : '')).join('').replace(/[ \t]+/g, ' ').trim(),
  }
}

/** 只用一张参考图时，句子里的引用直接去掉；用了几张就换成「图1」「图2」。邮箱和普通 @ 留着 */
export function editPrompt(doc: CanvasDoc, node: GenNode) {
  const used = usedRefs(doc, node)
  return splitPrompt(node.prompt.trim(), refsIn(doc))
    .map((p) => (typeof p === 'string' ? p : used.length > 1 ? `图${used.findIndex((r) => r.id === p.id) + 1}` : ''))
    .join('').replace(/[ \t]+/g, ' ').trim()
}
/** 除了 @ 之外写了什么 */
export const wordsOf = (doc: CanvasDoc, node: GenNode) => splitPrompt(node.prompt, refsIn(doc)).filter((p) => typeof p === 'string').join('').trim()

/** 把 @参考图 留在原句位置，并写明它是第几张，避免模型猜。 */
export function promptWithRefs(doc: CanvasDoc, node: GenNode) {
  const pieces = splitPrompt(node.prompt.trim(), refsIn(doc))
  const named = new Set(pieces.flatMap((p) => (typeof p === 'string' ? [] : [p.id])))
  const used = linkedRefs(doc, node.id).filter((ref) => named.has(ref.id))
  const order = new Map(used.map((ref, i) => [ref.id, i + 1]))
  const text = pieces.map((p) => (typeof p === 'string' ? p : order.has(p.id) ? `第${order.get(p.id)}张参考图「${p.name}」` : `@${labelOf(p.name)}`)).join('')
  const notes = used.map((ref, i) => `第${i + 1}张参考图是「${ref.name}」，参考强度 ${ref.weight}%`)
  /** 描述里引用了，但没连上或没放图片，送不过去的 */
  const missing = refsIn(doc).filter((ref) => named.has(ref.id) && !order.has(ref.id))
  return { text: notes.length ? `${text}\n${notes.join('；')}` : text, refs: used, missing }
}

// ---- 显卡与任务状态 ----
/** 第几次问显卡；比已经用上的那次更早问的，回来晚了就不要 */
let gpuAsked = 0
let gpuUsed = 0

async function refreshGpu() {
  const { userId } = get()
  const turn = ++gpuAsked
  const stale = () => {
    if (turn < gpuUsed || get().userId !== userId) return true
    gpuUsed = turn
    return false
  }
  try {
    const { gpu, times, waits } = await api.gpu()
    if (stale()) return
    set({ gpu, gpuTimes: times, waits, gpuAt: Date.now(), gpuError: null })
    tellWoken()
  } catch (err) {
    if (stale()) return
    // 读不到就如实显示，不沿用旧状态。已经知道用不了的先锁着，等确认恢复了再放开
    set({ gpu: get().gpu?.kind === 'unavailable' ? get().gpu : null, gpuTimes: NO_GPU_INFO.gpuTimes, waits: {}, gpuError: reasonOf(err) })
  }
}

/** 点了「提前开机」的人，开好时说一声 */
function tellWoken() {
  const { waking, gpu } = get()
  if (waking !== 'waiting' || !gpu || gpu.kind === 'waking') return
  set({ waking: null })
  const text = gpu.kind === 'unavailable' ? `显卡没有开成：${downText(gpu)}` : gpu.kind === 'sleeping' ? '显卡没有开成，请稍后再试' : '显卡开好了，现在提交马上就能画'
  toast(text)
  notify(text)
}

export async function wakeGpu() {
  const { userId, waking } = get()
  if (waking) return
  set({ waking: 'sending' })
  try {
    const { started } = await api.wakeGpu()
    if (get().userId !== userId) return
    // 开机之前问的那几次还会说“休眠中”，不能当成没开成
    gpuUsed = ++gpuAsked
    set({ waking: 'waiting' })
    toast(started ? '正在开机，开好会提醒你' : '已经有人在开机了，开好会提醒你')
    startPolling()
  } catch (err) {
    if (get().userId !== userId) return
    set({ waking: null })
    toast(reasonOf(err))
  }
}

export async function toggleNotify() {
  const state = await setNotify(get().notify !== 'on')
  set({ notify: state })
  if (state === 'on') toast('好，画好后会弹出系统通知')
  else if (state === 'blocked') toast('浏览器不让弹通知。点地址栏左边的图标，把「通知」改成允许')
}

/** 这个任务还要等多久，没有估计时为 null */
export const waitOf = (job: Job, waits: Record<string, Wait>): Wait | null =>
  waits[job.id] ?? (job.etaSec === null ? null : { ahead: null, etaSec: job.etaSec, late: job.late, download: null })

/** 提交或取消之后加一，让之前发出、现在才回来的旧列表作废 */
let epoch = 0
let jobsAsked = 0
let jobsUsed = 0

async function refreshJobs() {
  const { userId, jobs: before } = get()
  const at = epoch
  const turn = ++jobsAsked
  try {
    // 服务器没有带回模板编号时，沿用提交时记下的
    const templates = new Map(before.map((j) => [j.id, j.templateId]))
    const jobs = (await api.jobs()).map((j) => ({ ...j, templateId: j.templateId ?? templates.get(j.id) }))
    /** 刚结束的。同时问了两次时，先回来的那次已经报过，后一次就不算了 */
    const endedSince = (old: Job[]) => {
      const wasActive = new Set(old.filter(isActive).map((j) => j.id))
      return jobs.filter((j) => wasActive.has(j.id) && !isActive(j))
    }
    // 先读作品再更新任务，卡片从“作画中”直接变成成图，中间不闪空
    const works = endedSince(before).some((j) => j.status === 'done') ? await api.works().catch(() => null) : null
    if (at !== epoch || turn < jobsUsed || get().userId !== userId) return
    jobsUsed = turn
    const ended = endedSince(get().jobs)
    if (works) patchSpace(userId, () => ({ works }))
    set((s) => ({ jobs, problems: { ...s.problems, jobs: undefined } }))
    applyResults()
    announce(ended)
    if (works && get().worksOpen) void loadShelf()
  } catch (err) {
    if (get().userId === userId) set((s) => ({ problems: { ...s.problems, jobs: reasonOf(err) } }))
  }
}

/** 一次出几张的，等全部结束了再说一次 */
function announce(ended: Job[]) {
  const s = get()
  const nodes = s.spaces[s.userId].canvases.flatMap((c) => c.nodes).filter((n) => n.type === 'gen')
  const said = new Set<string>()
  for (const job of ended) {
    if (said.has(job.id)) continue
    const node = nodes.find((n) => jobIdsOf(n).includes(job.id))
    const batch = node ? jobsOf(node, s.jobs) : [job]
    if (batch.some(isActive)) continue
    batch.forEach((j) => said.add(j.id))
    const { name } = lookOf(job)
    const done = batch.filter((j) => j.status === 'done')
    const failed = batch.find((j) => j.status === 'failed')
    const show = () => void locateJob(batch[0])
    if (failed) {
      const text = `「${name}」${batch.length > 1 ? `有 ${batch.filter((j) => j.status === 'failed').length} 张` : ''}没有画成：${failed.error || '服务器没有说明原因'}`
      toast(text)
      if (!done.length) notify(text, show)
    }
    if (!done.length) continue
    const work = s.spaces[s.userId].works.find((w) => done.some((j) => j.id === w.jobId))
    const what = done.length > 1 ? `「${name}」${done.length} 张都画好了` : `「${work?.title ?? name}」画好了`
    notify(what, show)
    if (work) toast(`${what}，已存入我的作品`, { label: '查看', run: () => (done.length > 1 ? openWorks() : openDialog({ kind: 'work', id: work.id })) })
    else toast(what)
  }
}

/** 这张卡最近一次提交的任务编号 */
export const jobIdsOf = (node: GenNode) => (node.jobIds?.length ? node.jobIds : node.jobId ? [node.jobId] : [])
export const jobsOf = (node: GenNode, jobs: Job[]) => jobIdsOf(node).flatMap((id) => jobs.find((j) => j.id === id) ?? [])
/** 画过的每一张，新的在前 */
export const historyOf = (node: GenNode) => node.history ?? (node.result ? [node.result] : [])
/** 卡片上最多留这么多张，更早的在「我的作品」里 */
const HISTORY = 24

export function openWorks() {
  set({ worksOpen: true })
}

/** 任务的成图地址。任务里没带时，到作品里找 */
export const imageOf = (job: Job, works: { jobId: string | null; url: string }[]) => job.url || works.find((w) => w.jobId === job.id)?.url || ''

/** 把画完的图放到对应的卡片上，不管那张画布现在开没开着 */
export function applyResults() {
  const s = get()
  const space = s.spaces[s.userId]
  const done = new Map(s.jobs.filter((j) => j.status === 'done').map((j) => [j.id, j]))
  const canvases = space.canvases.map((c) => {
    let changed = false
    const nodes = c.nodes.map((n) => {
      if (n.type !== 'gen') return n
      const ids = jobIdsOf(n)
      const old = historyOf(n)
      const fresh = ids.flatMap((id) => {
        const job = done.get(id)
        const url = job && !old.some((r) => r.jobId === id) && n.result?.jobId !== id && imageOf(job, space.works)
        return job && url ? [{ jobId: job.id, url, styleId: job.styleId, tool: job.tool, templateId: job.templateId ?? n.templateId, ratio: job.ratio ?? n.ratio, prompt: job.prompt, before: n.compareUrl ?? '' }] : []
      })
      if (!fresh.length) return n
      changed = true
      // 这一批先画好的已经摆出来了，后面的只加进下面那一排，不打断正在看的
      const shown = n.result && ids.includes(n.result.jobId) ? n.result : fresh[0]
      return { ...n, result: shown, history: [...fresh.toReversed(), ...old].slice(0, HISTORY) }
    })
    return changed ? passOn({ ...c, nodes }, c) : c
  })
  if (canvases.some((c, i) => c !== space.canvases[i])) patchSpace(s.userId, () => ({ canvases }))
}

/** 后面连着空的参考图卡，或者卡里还是上次自动送来的图，就把正显示的那张送过去。用户自己放的图不动 */
function passOn(c: CanvasDoc, before: CanvasDoc): CanvasDoc {
  const url = (n?: CanvasNode) => (n?.type === 'gen' ? n.result?.url : undefined)
  const old = new Map(before.nodes.map((n) => [n.id, url(n)]))
  const fresh = new Map(c.nodes.flatMap((n) => (url(n) && url(n) !== old.get(n.id) ? [[n.id, url(n)!] as const] : [])))
  if (!fresh.size) return c
  return {
    ...c,
    nodes: c.nodes.map((n) => {
      if (n.type !== 'ref' || (n.mask && !n.output)) return n
      if (n.image && !(n.auto && n.image.kind === 'remote' && n.image.url === n.auto)) return n
      const next = c.edges.filter((e) => e.to === n.id).map((e) => fresh.get(e.from)).find(Boolean)
      return next ? ({ ...n, image: { kind: 'remote', url: next }, auto: next, mask: undefined, feather: undefined } as RefNode) : n
    }),
  }
}

/** 从画过的几张里挑一张摆到卡片上 */
export const showResult = (nodeId: string, jobId: string) =>
  patchCanvas((c) => passOn({ ...c, nodes: c.nodes.map((n) => (n.id === nodeId && n.type === 'gen' ? { ...n, result: historyOf(n).find((r) => r.jobId === jobId) ?? n.result } : n)) }, c))

let loop = 0
let wake = 0
/** 有任务时每 2 秒看一次进度，平时每 8 秒看一次显卡；页面在后台且没有任务时不看 */
export function startPolling() {
  const me = ++loop
  clearTimeout(wake)
  const step = async () => {
    const busy = get().jobs.some(isActive) || get().waking === 'waiting'
    if (busy || !document.hidden) await Promise.all([refreshGpu(), busy ? refreshJobs() : null])
    // 刚画完的那一轮也很快再看一次，让顶部状态及时从“生成中”变过来
    if (me === loop) wake = window.setTimeout(() => void step(), busy || get().jobs.some(isActive) ? 2000 : 8000)
  }
  void step()
}
export function stopPolling() {
  loop++
  clearTimeout(wake)
}
document.addEventListener('visibilitychange', () => !document.hidden && get().phase === 'ready' && startPolling())

// ---- 提交与取消 ----
const setSubmit = (nodeId: string, busy: boolean, error = '') => set((s) => ({ submits: { ...s.submits, [nodeId]: { busy, error } } }))

/** 参考图必须是服务器上的资源。还不是的先传上去，并记到卡片上，下次不用再传 */
async function assetOf(node: RefNode, image: ImageSource, userId: UserId, canvasId: string) {
  if (image.kind === 'remote' && image.assetId) return image.assetId
  try {
    const stored = await uploadImage(image, node.name)
    const doc = get().spaces[userId]?.canvases.find((c) => c.id === realId(canvasId))
    const now = doc?.nodes.find((n) => n.id === node.id)
    // 上传途中可能已经换了图
    if (now?.type === 'ref' && now.image === image) patchNode(node.id, { image: stored, ...(now.auto && image.kind === 'remote' && now.auto === image.url ? { auto: stored.url } : {}) }, userId, canvasId, true)
    return stored.assetId!
  } catch (err) {
    throw new Error(`参考图「${node.name}」没有准备好：${reasonOf(err)}`)
  }
}

/** 前面的卡片刚画好送过来的图，服务器自己就能取，不用先下载再传一遍。抠过的图要垫白底，仍走上传 */
const madeHere = (doc: CanvasDoc, ref: RefNode, image: ImageSource) =>
  image.kind === 'remote' && !image.assetId && ref.auto === image.url && image.url.startsWith('/_studio/') &&
  doc.edges.some((e) => e.to === ref.id && doc.nodes.some((n) => n.id === e.from && n.type === 'gen' && n.tool !== 'cutout'))
    ? image.url
    : undefined

/** 提交好了：记到任务列表和卡片上，开始看进度 */
function track(node: GenNode, jobs: Job[], compareUrl: string | undefined, userId: UserId, canvasId: string) {
  if (get().userId !== userId) return
  epoch++
  const ids = jobs.map((j) => j.id)
  set((x) => ({ jobs: [...jobs, ...x.jobs.filter((j) => !ids.includes(j.id))] }))
  patchCanvas((c) => ({
    ...c,
    nodes: c.nodes.map((n) => {
      if (n.id !== node.id || n.type !== 'gen') return n
      // 以前的成图没有记对比的原图，换新的之前先补上
      const stamp = (r: GenResult) => (r.before === undefined ? { ...r, before: n.compareUrl ?? '' } : r)
      return { ...n, result: n.result && stamp(n.result), history: historyOf(n).map(stamp), jobId: ids[0], jobIds: ids, compareUrl }
    }),
  }), userId, canvasId)
  setSubmit(node.id, false)
  applyResults()
  startPolling()
}

/** 放大和抠图：只要一张连好的图 */
async function runTool(node: GenNode, doc: CanvasDoc, userId: UserId, instead?: (body: api.JobRequest) => Promise<void>) {
  const tool = node.tool!
  const inputs = toolInputs(doc, node.id)
  if (inputs.length > 1) return toast(`${TOOLS[tool].name}一次处理一张图，请先断开多余的`)
  const [input] = inputs
  if (!input) return toast(doc.edges.some((e) => e.to === node.id) ? '前面那张卡还没有图，先放一张或先画出来' : '先连一张要处理的图')
  if (!instead) setSubmit(node.id, true)
  try {
    const { image } = input
    // 站内的图直接用原图；转存会压到 1400 像素，透明的地方也会变白
    const original = image.kind === 'remote' && (!input.ref || image.url.startsWith('/_studio/')) ? image.url : undefined
    const from: { url?: string; assetId?: string } = original ? { url: original } : { assetId: await assetOf(input.ref!, image, userId, doc.id) }
    const canvasId = await ensureCanvas(doc.id)
    const size = 'width' in image && image.width && image.height ? image.width / image.height : 0
    const body: api.JobRequest = { canvasId, nodeId: node.id, styleId: node.styleId, source: 'shared', ratio: size ? nearestRatio(size) : node.ratio, prompt: '', mode: tool, factor: tool === 'upscale' ? (node.factor ?? 2) : undefined, references: [{ ...from, weight: 100 }] }
    if (instead) return await instead(body)
    const sent = await api.submitJob(body)
    track(node, sent.jobs.map((j) => ({ ...j, tool })), from.url ?? `/_studio/assets/${from.assetId}`, userId, canvasId)
  } catch (err) {
    if (instead) toast(reasonOf(err))
    else if (get().userId === userId) setSubmit(node.id, false, reasonOf(err))
  }
}
const nearestRatio = (k: number) => (Object.keys(RATIO_SIZE) as Ratio[]).reduce((a, b) => (off(b, k) < off(a, k) ? b : a))
const off = (r: Ratio, k: number) => Math.abs(Math.log(RATIO_SIZE[r][0] / RATIO_SIZE[r][1] / k))

/** 检查齐了就开画。给了 instead 就只检查，把要提交的内容交给它 */
export async function generate(nodeId: string, instead?: (body: api.JobRequest) => Promise<void>) {
  const s = get()
  const { userId } = s
  const doc = activeCanvas(s)
  const node = doc.nodes.find((n) => n.id === nodeId)
  if (node?.type !== 'gen' || s.submits[nodeId]?.busy) return
  if (jobsOf(node, s.jobs).some(isActive)) return
  if (instead && node.source !== 'shared') return toast('外部接口没有节点图，换成共享显卡的模型再打开')
  const down = !instead && node.source === 'shared' && downText(s.gpu)
  if (down) return toast(`共享显卡现在用不了：${down}`)
  if (node.tool) return runTool(node, doc, userId, instead)
  const modes = modesOf(node)
  const mode = node.mode && modes.includes(node.mode) ? node.mode : undefined
  /** 图生图、改图、按姿势、按线稿：用哪张图只看描述里 @ 了谁 */
  const single = needsImage(mode)
  const textOnly = mode === 't2i'
  const prepared = promptWithRefs(doc, node)
  const used = usedRefs(doc, node)
  const prompt = single ? editPrompt(doc, node) : textOnly ? node.prompt.trim() : prepared.text
  const connected = linkedRefs(doc, nodeId)
  // 换成外部模型后，固定要参考图的工作流仍然要有图
  const needs = single || (needsImage(node.mode) && !!node.flow)
  const what = node.mode ? MODE_NAME[node.mode] : '这张卡'
  const at = (ref: RefNode) => ({ label: `加上 @${ref.name}`, run: () => patchNode(nodeId, { prompt: `@${labelOf(ref.name)} ${node.prompt.trim()}` }, userId, doc.id) })
  if (!wordsOf(doc, node)) return toast(single ? '请写下要画成什么样，不能只有参考图' : '先写一句画面描述。要用参考图时，在描述里输入 @ 再选那张图')
  // 预设和工作流里留的空还没填。用户自己写的省略号不拦
  if (!instead && /(去掉|[换改]成|只把|上的)……/.test(prompt)) return toast('先把描述里的「……」换成具体内容')
  const [lost] = prepared.missing
  const words = node.textWay && { label: '改回只按文字画', run: () => drawFromWords(nodeId, userId, doc.id) }
  if (!textOnly && lost && uploadingCards.has(lost.id)) return toast(`「${lost.name}」的图片还在上传，传好再点开始`)
  if (!textOnly && lost) return toast(lost.image ? `「${lost.name}」还没有连到这张生图卡，先把它连过来` : `「${lost.name}」还没有放图片，先上传一张`, words)
  if (needs && !connected.length) return toast(`「${what}」需要参考图：先把放好图的参考图卡连过来，再在描述里 @ 它`, words)
  if (!textOnly && connected.length && !used.length) return toast('连着的参考图还没有在描述里 @ 到，不会用上它', at(connected[0]))
  const most = (mode === 'i2i' || mode === 'edit') ? (sharedModelOf(node.styleId).maxRefs ?? 1) : 1
  if (single && used.length > most) return toast(most > 1 ? `一次最多用 ${most} 张参考图，请去掉多余的 @` : `「${what}」用 ${sharedModelOf(node.styleId).name} 画时只能用一张参考图，请去掉多余的 @`)
  // 官方模板只在共享显卡上跑；换成外部模型后就是普通的文字生图
  const template = node.source === 'shared' ? templateOf(node.templateId) : undefined
  if (template?.needsRef && !prepared.refs.length) return toast(`「${template.name}」要用参考图：先连一张参考图卡，再在描述里 @ 它`)
  const { channels } = s.spaces[userId]
  const model = imageModelOf(channels, node)
  if (node.source !== 'shared') {
    if (!enabledModels(channels, 'image').length) return toast('还没有勾选可用的生图模型', { label: '去设置', run: () => openSettings('image') })
    // 接口改过地址或取消勾选后，卡片上记着的模型可能已经不在了
    if (!model) return toast('这张卡选的生图模型已经不可用，请在卡片右上角重新选一个')
  }
  const refs = (textOnly ? [] : single ? used : prepared.refs).map((node) => ({ node, image: node.image! }))

  if (!instead) setSubmit(nodeId, true)
  try {
    // 涂抹只对改图有用，而且涂的是第一张
    const maskNode = mode === 'edit' && used[0]?.mask ? used[0] : undefined
    if (maskNode && instead) throw new Error('涂抹过的图只能在画布上改，清空涂抹后再打开')
    if (maskNode && used.length > 1) throw new Error('涂抹过的图一次只能单独改，请去掉其他参考图的 @，或清空涂抹')
    if (maskNode?.mask && !(await readMask(maskNode.mask)).data.some((v) => v > 0)) throw new Error('蒙版没有选区，请重新涂抹或清空后保存')
    const references: api.JobRequest['references'] = await Promise.all(refs.map(async (r) => {
      const url = node.source === 'shared' && !maskNode ? madeHere(doc, r.node, r.image) : undefined
      return { ...(url ? { url } : { assetId: await assetOf(r.node, r.image, userId, doc.id) }), weight: r.node.weight }
    }))
    const canvasId = await ensureCanvas(doc.id)
    const maskAssetId = maskNode?.mask ? (assetIdOf(maskNode.mask) ?? assetIdOf(await storeMask(maskNode.mask))) : undefined
    const outRatio = mode === 'i2i' && canResize(node) ? node.outRatio : undefined
    const from = refs[0]?.image
    const same = single && from && 'width' in from && from.width && from.height ? nearestRatio(from.width / from.height) : node.ratio
    const body: api.JobRequest = { canvasId, nodeId, styleId: node.styleId, templateId: template?.id, source: model?.key ?? 'shared', params: paramsToSend(model?.model.params, node.params), ratio: outRatio ?? same, outRatio, prompt, mode: mode === 'i2i' ? 'edit' : mode, references, maskAssetId, feather: maskNode ? featherValue(maskNode.feather ?? 0) : undefined, count: node.count }
    if (instead) return await instead(body)
    const sent = await api.submitJob(body)
    const compareUrl = mode !== 'edit' ? undefined : from?.kind === 'remote' ? from.url : `/_studio/assets/${references[0].assetId}`
    track(node, sent.jobs, compareUrl, userId, canvasId)
    if (sent.warning) toast(sent.warning)
  } catch (err) {
    if (instead) toast(reasonOf(err))
    else if (get().userId === userId) setSubmit(nodeId, false, reasonOf(err))
  }
}

export async function cancelJobs(ids: string[]) {
  const results = await Promise.allSettled(ids.map((id) => api.cancelJob(id)))
  epoch++
  const gone = ids.filter((_, i) => results[i].status === 'fulfilled')
  const stopped = get().jobs.filter((j) => gone.includes(j.id) && isActive(j)).map((j): Job => ({ ...j, status: 'cancelled', finishedAt: Date.now() }))
  set((s) => ({ jobs: s.jobs.map((j) => stopped.find((x) => x.id === j.id) ?? j) }))
  const bad = results.find((r) => r.status === 'rejected')
  if (gone.length) toast(ids.length > 1 ? `已取消 ${gone.length} 张` : '已取消')
  if (bad) toast(`${gone.length ? `有 ${ids.length - gone.length} 张` : ''}没有取消成功：${reasonOf(bad.reason)}`)
  // 同一批里先画好的，等的就是剩下这几张
  announce(stopped)
  void refreshJobs()
}

/** 定位任务所在的卡片，必要时先切换画布 */
export function locateJob(job: Job) {
  const doc = get().spaces[get().userId].canvases.find((c) => c.id === realId(job.canvasId))
  if (!doc?.nodes.some((n) => n.id === job.nodeId)) return toast('这张卡片已经不在画布上了，作品仍在「我的作品」里')
  if (activeCanvas(get()).id !== doc.id) openCanvas(doc.id)
  setTimeout(() => focusNode(job.nodeId), 60)
}

/** 这张卡能不能拿自己的结果接着改：改图和自由的图生图可以，版式固定的（三视图、表情表）不行 */
export const canLoop = (node: GenNode) => !node.tool && !node.flow?.lockRatio && node.flow?.kind !== 'template' && (node.mode === 'edit' || node.mode === 'i2i')

/**
 * 成图 → 右边接一张「输出结果」卡，以后每次画完都换成最新那张。
 * 接着改的卡片再把它接回自己的左边，多一张可以 @ 的参考图，原来的连线都不动。
 */
export function resultToRef(nodeId: string) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const node = doc.nodes.find((n) => n.id === nodeId)
  if (node?.type !== 'gen' || !node.result) return
  const loop = canLoop(node)
  const { url } = node.result
  const image: ImageSource = { kind: 'remote', url }
  const old = doc.nodes.find((n): n is RefNode => n.type === 'ref' && !!n.output && doc.edges.some((e) => e.from === nodeId && e.to === n.id))
  const before = { nodes: doc.nodes, edges: doc.edges }
  const id = old?.id ?? addNode({ type: 'ref', name: freeRefName('输出结果', doc.nodes), named: true, output: true, image, auto: url, weight: 60 }, spotRight(nodeId, 'ref'))
  const name = old?.name ?? activeCanvas(get()).nodes.flatMap((n) => (n.id === id && n.type === 'ref' ? [n.name] : []))[0]
  const has = (from: string, to: string) => doc.edges.some((e) => e.from === from && e.to === to)
  const added = [...(has(nodeId, id) ? [] : [{ id: uid(), from: nodeId, to: id }]), ...(loop && !has(id, nodeId) ? [{ id: uid(), from: id, to: nodeId }] : [])]
  patchCanvas((c) => ({ ...c, edges: [...c.edges, ...added], nodes: c.nodes.map((n) => (n.id === id && n.type === 'ref' ? { ...n, image, auto: url, mask: undefined, feather: undefined } : n)) }))
  requestAnimationFrame(() => reveal(id))
  toast(loop ? `已接成「${name}」。要接着改它，在描述里输入 @ 选中它` : `已接出「${name}」，可以连到别的生图卡`, {
    label: '撤销',
    run: () => patchCanvas((c) => ({
      ...c,
      nodes: old ? c.nodes.map((n) => (n.id === id ? (before.nodes.find((x) => x.id === id) ?? n) : n)) : c.nodes.filter((n) => n.id !== id),
      edges: c.edges.filter((e) => (old ? !added.some((x) => x.id === e.id) : e.from !== id && e.to !== id)),
    }), userId, doc.id),
  })
}
