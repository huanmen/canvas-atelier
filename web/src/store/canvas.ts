/** 画布操作：节点、连线、视图、画布文档 */
import { uid } from '../lib/format'
import { isActive } from '../lib/gpu'
import { reasonOf } from '../lib/http'
import { arrange, bounds, findSpot, fitView, linkProblem, READ_ZOOM, NODE_HEIGHT, NODE_WIDTH, nodeRect, zoomAt, type Insets } from '../lib/geometry'
import { storeMask } from '../lib/files'
import { STYLE_MAP } from '../content/styles'
import { flowOf, galleryFlow, loadTexts, lookOf, mineFlow, PLAIN_KREA, templateOf, type GalleryItem, type LibraryTemplate } from '../content/library'
import { canResize, EDIT_STYLE, LEAD, leadOf, MODE_NAME, modeAfter, modesOf, refModeOf, sharedModelOf, wordsOnly, type SharedModel } from '../content/sharedModels'
import { FLOW_MAP, REF_SLOT, tagOf, type Flow, type Workflow } from '../content/workflows'
import { freeRefName, labelOf, nextRefName, renameRefIn, tidyRefNames } from '../lib/refs'
import type { CanvasDoc, CanvasNode, GenNode, ImageSource, MyTemplate, RefNode, StyleId, TextNode, UserId, Viewport } from '../types'
import { activeCanvas, realId, useStudio } from './studio'
import { toast } from './ui'

const set = useStudio.setState
const get = useStudio.getState

export type NewNode = Omit<TextNode, 'id' | 'x' | 'y'> | Omit<RefNode, 'id' | 'x' | 'y'> | Omit<GenNode, 'id' | 'x' | 'y'>
type AnyPatch = Partial<Omit<TextNode, 'type' | 'id'>> & Partial<Omit<RefNode, 'type' | 'id'>> & Partial<Omit<GenNode, 'type' | 'id'>>

export function patchCanvas(fn: (c: CanvasDoc) => CanvasDoc, userId: UserId = get().userId, canvasId?: string) {
  set((s) => {
    const space = s.spaces[userId]
    // 请求回来或点「撤销」时，账号可能已经换了
    if (!space) return s
    const id = canvasId ? realId(canvasId) : space.activeId
    return { spaces: { ...s.spaces, [userId]: { ...space, canvases: space.canvases.map((c) => (c.id === id ? fn(c) : c)) } } }
  })
}

export function patchNode(id: string, patch: AnyPatch, userId: UserId = get().userId, canvasId: string = activeCanvas(get()).id, sameImage = false) {
  let before: RefNode | undefined
  patchCanvas((c) => ({ ...c, nodes: c.nodes.map((n) => {
    if (n.id !== id) return n
    if (n.type === 'ref' && 'image' in patch && n.image !== patch.image && !sameImage) {
      before = n
      return { ...n, ...patch, mask: undefined, feather: undefined } as RefNode
    }
    return { ...n, ...patch } as CanvasNode
  }) }), userId, canvasId)
  if (before?.image && before.mask) {
    const old = before
    toast('已换图', { label: '撤销', run: () => patchCanvas((c) => ({ ...c, nodes: c.nodes.map((n) => n.id === id ? { ...n, image: old.image, mask: old.mask, feather: old.feather } as RefNode : n) }), userId, canvasId) })
  }
}

/** 保存涂抹。先记在卡片上，再传到服务器换成地址：画布里不留整张蒙版，存起来才快 */
export async function saveMask(id: string, mask: string | undefined, feather: number) {
  const { userId } = get()
  const canvasId = activeCanvas(get()).id
  patchNode(id, { mask, feather })
  if (mask) await shrinkMask(id, mask, userId, canvasId)
}
async function shrinkMask(id: string, mask: string, userId: UserId, canvasId: string) {
  // 没传上去也不要紧：蒙版还在卡片上，提交时会再传
  const url = await storeMask(mask).catch(() => '')
  const now = get().spaces[userId]?.canvases.find((c) => c.id === realId(canvasId))?.nodes.find((n) => n.id === id)
  if (url && now?.type === 'ref' && now.mask === mask) patchNode(id, { mask: url }, userId, canvasId)
}
/** 以前的画布把整张蒙版存在里面，打开后挪到服务器上 */
export async function shrinkMasks() {
  const { userId, spaces } = get()
  for (const c of spaces[userId].canvases) for (const n of c.nodes) if (n.type === 'ref' && n.mask?.startsWith('data:')) await shrinkMask(n.id, n.mask, userId, c.id)
}

// ---- 视图 ----
let stage: HTMLElement | null = null
export const setStage = (el: HTMLElement | null) => {
  stage = el
}
export const stageSize = () => ({ w: stage?.clientWidth ?? 1200, h: stage?.clientHeight ?? 800 })
export const LEFT_W = 264
export const RIGHT_W = 332
/** 左下角小地图连同边距占的范围 */
const MAP_W = 198
const MAP_H = 172

export function insets(): Insets {
  const s = get()
  const { w } = stageSize()
  const overlay = w < 1080
  return {
    left: (s.leftOpen && !overlay ? LEFT_W : 0) + 28,
    right: (s.rightOpen && !overlay ? RIGHT_W : 0) + 28,
    // 左侧收起时给左上角的展开按钮让出位置
    top: s.leftOpen && !overlay ? 28 : 60,
    bottom: 84,
  }
}

const currentView = (): Viewport => activeCanvas(get()).view ?? { x: 0, y: 0, k: 1 }
export const setView = (view: Viewport) => patchCanvas((c) => ({ ...c, view }))

let anim = 0
function animate(ms: number, step: (t: number) => void) {
  cancelAnimationFrame(anim)
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return step(1)
  const start = performance.now()
  const frame = (now: number) => {
    const p = Math.min(1, Math.max(0, (now - start) / ms))
    step(1 - Math.pow(1 - p, 3))
    if (p < 1) anim = requestAnimationFrame(frame)
  }
  anim = requestAnimationFrame(frame)
}
export const stopAnimation = () => cancelAnimationFrame(anim)

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
function glide(to: Viewport) {
  const from = currentView()
  animate(320, (t) => setView({ x: lerp(from.x, to.x, t), y: lerp(from.y, to.y, t), k: lerp(from.k, to.k, t) }))
}

export function fitCanvas(smooth = true) {
  const to = fitView(activeCanvas(get()).nodes, stageSize(), insets())
  if (smooth) glide(to)
  else setView(to)
}

/** 字还看得清的比例下，这些卡片能不能一起放进画面 */
function fitsAll(nodes: CanvasNode[]) {
  const b = bounds(nodes)
  const { w, h } = stageSize()
  const i = insets()
  return !b || (b.w * READ_ZOOM <= w - i.left - i.right && b.h * READ_ZOOM <= h - i.top - i.bottom)
}

export function zoomTo(k: number) {
  const { w, h } = stageSize()
  const i = insets()
  glide(zoomAt(currentView(), i.left + (w - i.left - i.right) / 2, i.top + (h - i.top - i.bottom) / 2, k))
}

function viewCenter() {
  const { w, h } = stageSize()
  const i = insets()
  const v = currentView()
  return { x: (i.left + (w - i.left - i.right) / 2 - v.x) / v.k, y: (i.top + (h - i.top - i.bottom) / 2 - v.y) / v.k }
}

export function focusNode(id: string) {
  const node = activeCanvas(get()).nodes.find((n) => n.id === id)
  if (!node) return false
  const r = nodeRect(node)
  const { w, h } = stageSize()
  const i = insets()
  const k = currentView().k
  glide({ k, x: i.left + (w - i.left - i.right) / 2 - (r.x + r.w / 2) * k, y: i.top + (h - i.top - i.bottom) / 2 - (r.y + r.h / 2) * k })
  select(id)
  return true
}

/** 选中一张卡片；已经看得见就不挪画面 */
export function showNode(id: string) {
  if (inView(id)) select(id)
  else focusNode(id)
}

function inView(id: string) {
  const node = activeCanvas(get()).nodes.find((n) => n.id === id)
  if (!node) return false
  const r = nodeRect(node)
  const v = currentView()
  const { w, h } = stageSize()
  const i = insets()
  return r.x * v.k + v.x >= i.left && (r.x + r.w) * v.k + v.x <= w - i.right && r.y * v.k + v.y >= i.top && (r.y + r.h) * v.k + v.y <= h - i.bottom
}
export const reveal = (id: string) => inView(id) || fitCanvas()

// ---- 选择 ----
export function select(id: string | null) {
  const node = id ? activeCanvas(get()).nodes.find((n) => n.id === id) : null
  set((s) => ({ selectedId: node?.id ?? null, selectedIds: [], targetGenId: node?.type === 'gen' ? node.id : s.targetGenId }))
}

/** 现在选中的卡片，不管是一张还是一组 */
export const selection = () => {
  const { selectedId, selectedIds } = get()
  return selectedId ? [selectedId] : selectedIds
}

/** 同一套工作流的卡片是一个整体：给出其中一张，就带上其余几张 */
export function withGroup(ids: string[], doc = activeCanvas(get())) {
  const groups = new Set(doc.nodes.flatMap((n) => (n.group && ids.includes(n.id) ? [n.group] : [])))
  return groups.size ? doc.nodes.filter((n) => ids.includes(n.id) || (n.group && groups.has(n.group))).map((n) => n.id) : ids
}

/** 拆成单独的卡片，连线都留着 */
export function ungroup(group: string) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const ids = new Set(doc.nodes.filter((n) => n.group === group).map((n) => n.id))
  const mark = (value?: string) => patchCanvas((c) => ({ ...c, nodes: c.nodes.map((n) => (ids.has(n.id) ? ({ ...n, group: value } as CanvasNode) : n)) }), userId, doc.id)
  mark()
  toast('已拆开，每张卡片可以单独移动', { label: '撤销', run: () => mark(group) })
}

/** 选中一组卡片。只剩一张时等同于单选 */
export function selectMany(ids: string[]) {
  if (ids.length < 2) return select(ids[0] ?? null)
  set({ selectedId: null, selectedIds: ids })
}

/** 按住 Shift：没选的加进来；这几张本来都选着，就去掉 */
export const toggled = (base: string[], ids: string[]) => (ids.every((id) => base.includes(id)) ? base.filter((id) => !ids.includes(id)) : [...new Set([...base, ...ids])])

/** AI 建议与画风要作用到哪张生图卡 */
export function targetGen(): GenNode | null {
  const s = get()
  const nodes = activeCanvas(s).nodes
  const byId = (id: string | null) => nodes.find((n): n is GenNode => n.id === id && n.type === 'gen' && !n.tool)
  return byId(s.selectedId) ?? byId(s.targetGenId) ?? null
}

// ---- 节点 ----
export const blankGen = (styleId: StyleId): Omit<GenNode, 'id' | 'x' | 'y'> => ({
  type: 'gen', styleId, source: 'shared', ratio: STYLE_MAP[styleId].ratio, mode: 't2i', prompt: STYLE_MAP[styleId].prompt, useLinkedText: false, result: null, jobId: null,
})

export function addNode(node: NewNode, at?: { x: number; y: number }) {
  const id = uid()
  const doc = activeCanvas(get())
  const c = viewCenter()
  const pos = at ?? findSpot(doc.nodes, { w: NODE_WIDTH[node.type], h: NODE_HEIGHT[node.type] }, c.x, c.y)
  patchCanvas((d) => ({ ...d, nodes: [...d.nodes, { ...node, id, ...pos } as CanvasNode] }))
  select(id)
  requestAnimationFrame(() => reveal(id))
  return id
}

export const addGen = (styleId: StyleId = 'qwen', at?: { x: number; y: number }) => addNode(blankGen(styleId), at)
export const addText = (at?: { x: number; y: number }) => addNode({ type: 'text', title: '文本 / 分镜', text: '' }, at)
export const addRef = (image: ImageSource | null = null, at?: { x: number; y: number }) =>
  addNode({ type: 'ref', name: nextRefName(activeCanvas(get()).nodes), image, weight: 60 }, at)

/** 给参考图改名，画面描述里引用它的标记一起换 */
export function renameRef(id: string, raw: string) {
  const name = raw.replace(/@/g, '').replace(/\s+/g, ' ').trim().slice(0, 20)
  if (!name) return
  patchCanvas((c) => {
    const node = c.nodes.find((n) => n.id === id)
    if (node?.type !== 'ref' || node.name === name) return c
    const next = renameRefIn(c, id, freeRefName(name, c.nodes.filter((n) => n.id !== id)))
    return { ...next, nodes: next.nodes.map((n) => (n.id === id ? { ...n, named: true } : n)) }
  })
}

export function removeNodes(picked: string[]) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const gone = new Set(withGroup(picked, doc))
  const nodes = doc.nodes.filter((n) => gone.has(n.id))
  if (!nodes.length) return
  const { submits, jobs } = get()
  if (nodes.some((n) => submits[n.id]?.busy || (n.type === 'gen' && jobs.some((j) => isActive(j) && (j.id === n.jobId || n.jobIds?.includes(j.id)))))) return toast('这张卡正在画，先取消再删')
  const edges = doc.edges.filter((e) => gone.has(e.from) || gone.has(e.to))
  let back: Change[] = []
  patchCanvas((c) => {
    const left = wordsAgain({ ...c, nodes: c.nodes.filter((n) => !gone.has(n.id)), edges: c.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) }, new Set(edges.map((e) => e.to)))
    back = left.back
    return left.doc
  })
  set((s) => ({
    selectedId: gone.has(s.selectedId ?? '') ? null : s.selectedId, selectedIds: s.selectedIds.filter((id) => !gone.has(id)),
    targetGenId: gone.has(s.targetGenId ?? '') ? null : s.targetGenId, linkFrom: null,
  }))
  toast(`${nodes.length > 1 ? `已删除 ${nodes.length} 张卡片` : '已删除卡片'}${back.length ? '，连着的生图卡改回只按文字画' : ''}`, {
    label: '撤销',
    run: () =>
      patchCanvas((c) => {
        const all = new Set([...c.nodes.map((n) => n.id), ...gone])
        // 删掉之后新放的参考图可能用了同一个名字
        return tidyRefNames({ ...c, nodes: [...undoWords(c.nodes, back), ...nodes], edges: [...c.edges, ...edges.filter((e) => all.has(e.from) && all.has(e.to))] })
      }, userId, doc.id),
  })
}

/** 把几张卡片从各自的起点一起挪开同样的距离 */
export function moveNodes(from: Record<string, { x: number; y: number }>, dx: number, dy: number) {
  patchCanvas((c) => ({ ...c, nodes: c.nodes.map((n) => (from[n.id] ? { ...n, x: Math.round(from[n.id].x + dx), y: Math.round(from[n.id].y + dy) } : n)) }))
}

const hasRef = (doc: CanvasDoc, id: string) => doc.edges.some((e) => e.to === id && doc.nodes.some((n) => n.id === e.from && n.type === 'ref'))

/** 接着参考图时自己选了模型或画风：改回只按文字画也用新选的 */
const wayWith = ({ textWay }: GenNode, styleId: StyleId, templateId?: string) => textWay && { textWay: { ...textWay, styleId, templateId } }

/** 换画风或官方模板 */
export function pickLook(id: string, look: { styleId: StyleId; templateId?: string }) {
  const doc = activeCanvas(get())
  const node = doc.nodes.find((n) => n.id === id)
  if (node?.type !== 'gen') return
  if (node.flow) return
  // 换了画风或模板，卡片就不再叫原来的模板名；描述没变，译文仍然可用
  patchNode(id, { ...wayWith(node, look.styleId, look.templateId), styleId: look.styleId, templateId: look.templateId, gallery: node.gallery && { id: node.gallery.id }, mode: node.source === 'shared' ? modeAfter(look.styleId, node, hasRef(doc, id)) : undefined })
}

/** 改用共享显卡上的某个模型。现在的画风不是用它画的，就换成用它的画风 */
export function pickSharedModel(id: string, model: SharedModel) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const node = doc.nodes.find((n) => n.id === id)
  if (node?.type !== 'gen') return
  const { source, imageModelKey, styleId, templateId, textWay } = node
  const keep = sharedModelOf(styleId) === model
  const plain = node.flow && model.engine === 'Krea' ? PLAIN_KREA : undefined
  const way = keep ? wayWith(node, styleId, templateId) : wayWith(node, model.styleId, plain)
  // 工作流和模板的名字、作画方式都不变，只换用来画的模型
  if (node.flow) return patchNode(id, { source: 'shared', imageModelKey: undefined, ...way, ...(!keep && { styleId: model.styleId, templateId: plain }) })
  const mode = keep ? node.mode : modeAfter(model.styleId, node, hasRef(doc, id))
  patchNode(id, { source: 'shared', imageModelKey: undefined, mode, ...way, ...(!keep && { styleId: model.styleId, templateId: undefined }) })
  if (!keep) toast(`已换成 ${model.name}，画风改为「${STYLE_MAP[model.styleId].name}」`, { label: '撤销', run: () => patchNode(id, { source, imageModelKey, styleId, templateId, textWay, mode: node.mode }, userId, doc.id) })
}

/** 换成外部模型。从工作流放下来的卡片还记着作画方式，要不要参考图照旧 */
export const pickOutside = (node: GenNode, key: string) => patchNode(node.id, { source: key, imageModelKey: key, mode: node.flow ? node.mode : undefined })

/** 把一段描述写进生图卡，可撤销 */
export function writePrompt(id: string, prompt: string, message: string, useLinkedText = false) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const node = doc.nodes.find((n) => n.id === id)
  if (node?.type !== 'gen') return
  const before = { prompt: node.prompt, useLinkedText: node.useLinkedText, polishedFrom: node.polishedFrom }
  // 新描述已经完整，不再叠加文本卡，避免重复
  patchNode(id, { prompt, useLinkedText, polishedFrom: undefined })
  toast(message, { label: '撤销', run: () => patchNode(id, before, userId, doc.id) })
}

export function fillPrompt(text: string) {
  const gen = targetGen()
  if (gen) {
    writePrompt(gen.id, text, `已填入「${lookOf(gen).name}」生图卡`)
    select(gen.id)
    return
  }
  const id = addGen()
  patchNode(id, { prompt: text })
  toast('画布上没有选中的生图卡，已新建一张并填好')
}

export function addStoryboard(texts: { label: string; text: string }[]) {
  const c = viewCenter()
  const doc = activeCanvas(get())
  const start = doc.nodes.length ? Math.max(...doc.nodes.map((n) => nodeRect(n).y + nodeRect(n).h)) + 60 : c.y - 100
  const left = doc.nodes.length ? Math.min(...doc.nodes.map((n) => n.x)) : c.x - 560
  const nodes: CanvasNode[] = texts.map((t, i) => ({ id: uid(), type: 'text', title: t.label, text: t.text, x: left + i * 288, y: start }))
  patchCanvas((d) => ({ ...d, nodes: [...d.nodes, ...nodes] }))
  requestAnimationFrame(() => fitCanvas())
  toast(`已铺成 ${texts.length} 张分镜卡，拖动圆点就能连到生图卡`)
}

/** 改图卡多一排预设，比普通生图卡高 */
const EDIT_HEIGHT = 720

/** 把一整套连好的卡片放到空白处；给了 at 就放在那里 */
export function addWorkflow(flow: Workflow | Flow, spot?: { x: number; y: number }) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const c = viewCenter()
  const right = Math.max(...flow.cards.map((n) => n.x + NODE_WIDTH[n.type]))
  const bottom = Math.max(...flow.cards.map((n) => n.y + (n.mode === 'edit' ? EDIT_HEIGHT : NODE_HEIGHT[n.type])))
  const at = spot ?? findSpot(doc.nodes, { w: right, h: bottom }, c.x, c.y)
  const placed: CanvasNode[] = []
  const tag = 'tag' in flow ? flow.tag : tagOf(flow)
  const group = flow.cards.length > 1 ? uid() : undefined
  for (const { x, y, styleId, templateId, gallery, mode, outRatio, tool, title, name, output, ratio, prompt, type, source, params, lockRatio } of flow.cards) {
    const base = { id: uid(), x: at.x + x, y: at.y + y, ...(group && { group }) }
    if (type === 'text') placed.push({ ...base, type, title: title ?? '文本 / 分镜', text: '' })
    else if (type === 'ref') placed.push({ ...base, type, name: name ? freeRefName(name, [...doc.nodes, ...placed]) : nextRefName([...doc.nodes, ...placed]), image: null, weight: 60, ...(name && { named: true }), ...(output && { output }) })
    else placed.push({ ...(blankGen(styleId ?? 'moss') as GenNode), ...base, ...(templateId && { templateId }), ...(gallery && { gallery }), flow: lockRatio ? { ...tag, lockRatio } : tag, ...(mode && { mode }), ...(outRatio && { outRatio, ratio: outRatio }), ...(tool && { tool, flow: undefined, prompt: '', mode: undefined, factor: tool === 'upscale' ? (2 as const) : undefined }), ...(ratio && { ratio }), ...(prompt && { prompt }), ...(source && source !== 'shared' && { source, imageModelKey: source }), ...(params && { params }) })
  }
  // 描述里给参考图留的位置，换成刚放下的那张
  const nodes = placed.map((n, i) => {
    const ref = flow.links.filter(([, to]) => to === i).map(([from]) => placed[from]).find((x) => x.type === 'ref')
    return n.type === 'gen' && ref?.type === 'ref' ? { ...n, prompt: n.prompt.replace(REF_SLOT, `@${labelOf(ref.name)}`) } : n
  })
  const edges = flow.links.map(([from, to]) => ({ id: uid(), from: nodes[from].id, to: nodes[to].id, label: tag.name }))
  patchCanvas((d) => ({ ...d, nodes: [...d.nodes, ...nodes], edges: [...d.edges, ...edges] }))
  select((nodes.find((n) => n.type === 'gen') ?? nodes[0]).id)
  // 第一帧量出卡片的真实高度，第二帧再对准
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (activeCanvas(get()).id !== realId(doc.id)) return
    // 拖到指定位置的，看得见就不挪画面
    if (spot && nodes.every((n) => inView(n.id))) return
    // 画布太大、缩到最小也放不下时，只对准新放的这一套
    const all = activeCanvas(get()).nodes
    const shown = fitsAll(all) ? all : nodes
    const inset = insets()
    const { h } = stageSize()
    const to = fitView(shown, stageSize(), inset)
    const covered = nodes.some((n) => {
      const r = nodeRect(n)
      return r.x * to.k + to.x < inset.left - 28 + MAP_W && (r.y + r.h) * to.k + to.y > h - MAP_H
    })
    glide(covered ? fitView(shown, stageSize(), { ...inset, bottom: MAP_H }) : to)
  }))
  toast(`已放好「${flow.name}」`, {
    label: '撤销',
    run: () => {
      const gone = new Set(nodes.map((n) => n.id))
      patchCanvas((d) => ({ ...d, nodes: d.nodes.filter((n) => !gone.has(n.id)), edges: d.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) }), userId, doc.id)
      set((s) => ({ selectedId: gone.has(s.selectedId ?? '') ? null : s.selectedId, targetGenId: gone.has(s.targetGenId ?? '') ? null : s.targetGenId, linkFrom: null }))
    },
  })
}

export const addMine = (t: MyTemplate, at?: { x: number; y: number }) => addWorkflow(mineFlow(t), at)
export const addTemplate = (t: LibraryTemplate, at?: { x: number; y: number }) => addWorkflow(flowOf(t), at)

/** 社区模板的描述用到时才读，读到了再放卡片 */
export async function addGallery(t: GalleryItem, at?: { x: number; y: number }) {
  const { userId } = get()
  const { id } = activeCanvas(get())
  try {
    const texts = await loadTexts(t.id)
    if (get().phase !== 'ready' || get().userId !== userId) return
    if (activeCanvas(get()).id !== realId(id)) return toast(`画布已经切换，「${t.name}」没有放进来，请再点一次`)
    addWorkflow(galleryFlow(t, texts), at)
  } catch (err) {
    toast(`「${t.name}」没有读到：${reasonOf(err)}`)
  }
}

/** 右边紧挨着的空位：不压住别的卡片 */
export function spotRight(id: string, type: CanvasNode['type'], h = NODE_HEIGHT[type]) {
  const { nodes } = activeCanvas(get())
  const from = nodeRect(nodes.find((n) => n.id === id)!)
  const x = from.x + from.w + 110
  const w = NODE_WIDTH[type]
  let y = from.y
  for (let i = 0; i < 40; i++) {
    const hit = nodes.map(nodeRect).find((r) => r.x < x + w + 24 && x < r.x + r.w + 24 && r.y < y + h + 24 && y < r.y + r.h + 24)
    if (!hit) break
    y = hit.y + hit.h + 40
  }
  return { x, y: Math.round(y) }
}

/** 等比放大：在右边接一张放大卡，原来的卡片不动 */
export function addUpscale(id: string) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const old = doc.nodes.find((n): n is GenNode => n.type === 'gen' && n.tool === 'upscale' && doc.edges.some((e) => e.from === id && e.to === n.id))
  if (old) return void focusNode(old.id)
  const added = addNode({ ...(blankGen('qwen') as GenNode), tool: 'upscale', factor: 2, prompt: '', mode: undefined }, spotRight(id, 'gen', 420))
  patchCanvas((c) => ({ ...c, edges: [...c.edges, { id: uid(), from: id, to: added }] }))
  toast('已接上放大卡，选好倍数再点「开始放大」', { label: '撤销', run: () => patchCanvas((c) => ({ ...c, nodes: c.nodes.filter((n) => n.id !== added), edges: c.edges.filter((e) => e.to !== added && e.from !== added) }), userId, doc.id) })
}

// ---- 连线 ----
export function toggleLink(from: string, to: string) {
  const doc = activeCanvas(get())
  const existing = doc.edges.find((e) => e.from === from && e.to === to)
  set({ linkFrom: null })
  if (existing) return unlink(existing.id)
  const problem = linkProblem(doc, from, to)
  if (problem) return toast(problem)
  patchCanvas((c) => ({ ...c, edges: [...c.edges, { id: uid(), from, to }] }))
  const source = doc.nodes.find((n) => n.id === from)
  const target = doc.nodes.find((n) => n.id === to)
  if (source?.type === 'gen' && source.result && target?.type === 'ref' && !target.image) patchNode(to, { image: { kind: 'remote', url: source.result.url }, auto: source.result.url })
  const withRef = target?.type === 'gen' && !target.tool && target.mode === 't2i' && !target.modeLocked && !target.flow && modesOf(target).length > 1 ? refModeOf(target.styleId) : undefined
  if (source?.type === 'ref' && withRef) {
    const { styleId, templateId, mode, outRatio } = target as GenNode
    patchNode(to, { mode: withRef, textWay: { styleId, templateId, mode, outRatio } })
    toast(`已连上，这张卡改用「${MODE_NAME[withRef]}」。在描述里输入 @ 选中参考图才会用到它`)
    return
  }
  if (source?.type === 'ref' && target?.type === 'gen' && onlyWords(target) && (target.flow || !target.modeLocked)) return drawWithRef(to, from)
  toast(source?.type === 'ref' ? '已连上。要使用这张参考图，请在画面描述里输入 @ 再选中它' : '已连上')
}

export const onlyWords = (node: GenNode) => wordsOnly(node, !!templateOf(node.templateId)?.needsRef)

/** 只按文字画的卡片用上参考图：换成会看图的模型，描述里补上这张图。原来的设定记着，能改回去 */
export function drawWithRef(id: string, refId: string) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const node = doc.nodes.find((n) => n.id === id)
  const ref = doc.nodes.find((n) => n.id === refId)
  if (node?.type !== 'gen' || ref?.type !== 'ref' || !onlyWords(node)) return
  const { styleId, templateId, mode, ratio, outRatio, prompt } = node
  const mention = `@${labelOf(ref.name)}`
  const keep = canResize(node)
  const next = prompt.includes(mention) ? prompt : prompt.trim() ? `${leadOf(mention)}${prompt.trim()}` : `${mention} `
  patchNode(id, { mode: 'i2i', outRatio: ratio, prompt: next, polishedFrom: undefined, textWay: { styleId, templateId, mode, outRatio }, ...(!keep && { styleId: EDIT_STYLE, templateId: undefined }) })
  toast(`${keep ? '已连上，会照着参考图画' : `已连上。${sharedModelOf(styleId).name} 不擅长看图，已换成 ${sharedModelOf(EDIT_STYLE).name} 照着参考图画`}。描述里写了别的主角，记得删掉`, { label: '改回只按文字画', run: () => drawFromWords(id, userId, doc.id) })
}

/** 改回只按文字画的样子。后来写的描述留着 */
function wordsBack(node: GenNode): GenNode {
  const way = node.textWay
  if (!way) return node
  const next: GenNode = { ...node, ...way, modeLocked: node.flow ? node.modeLocked : undefined, textWay: undefined }
  const prompt = node.prompt.replace(LEAD, '').replace(/^@\S+\s*$/, '')
  return { ...next, mode: next.flow || modesOf(next).includes('t2i') ? way.mode : undefined, ...(prompt !== node.prompt && { prompt, polishedFrom: undefined }) }
}

interface Change { was: GenNode; now: GenNode }
/** ids 里最后一张参考图没了的生图卡，改回只按文字画。自己选定过作画方式的不动 */
function wordsAgain(c: CanvasDoc, ids: Set<string>) {
  const back: Change[] = []
  const nodes = c.nodes.map((n) => {
    if (n.type !== 'gen' || !n.textWay || !ids.has(n.id) || (n.modeLocked && !n.flow) || hasRef(c, n.id)) return n
    const now = wordsBack(n)
    back.push({ was: n, now })
    return now
  })
  return { doc: { ...c, nodes }, back }
}
/** 撤销上面这一步。这之后又写的描述留着；另选过画法的卡片不动 */
const undoWords = (nodes: CanvasNode[], back: Change[]) => nodes.map((n) => {
  const b = back.find((x) => x.now.id === n.id)
  if (!b || n.type !== 'gen' || n.styleId !== b.now.styleId || n.templateId !== b.now.templateId || n.mode !== b.now.mode || !!n.modeLocked !== !!b.now.modeLocked || n.source !== b.now.source) return n
  const { styleId, templateId, mode, outRatio, textWay, prompt, polishedFrom } = b.was
  return { ...n, styleId, templateId, mode, outRatio, textWay, ...(n.prompt === b.now.prompt ? { prompt, polishedFrom } : { prompt: `${LEAD.exec(prompt)?.[0] ?? ''}${n.prompt}` }) }
})

export function drawFromWords(id: string, userId: UserId = get().userId, canvasId = activeCanvas(get()).id) {
  const node = get().spaces[userId]?.canvases.find((c) => c.id === realId(canvasId))?.nodes.find((n) => n.id === id)
  if (node?.type !== 'gen' || !node.textWay) return
  patchNode(id, wordsBack(node), userId, canvasId)
}

/** 在左边放一张空的参考图卡，并接到这张生图卡上 */
export function addRefFor(id: string) {
  const { nodes } = activeCanvas(get())
  const node = nodes.find((n) => n.id === id)
  if (node?.type !== 'gen') return
  const w = NODE_WIDTH.ref
  const at = findSpot(nodes, { w, h: 200 }, node.x - 144 - w / 2, node.y + 100)
  toggleLink(addRef(null, at), id)
}

export function unlink(edgeId: string) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const edge = doc.edges.find((e) => e.id === edgeId)
  if (!edge) return
  let back: Change[] = []
  patchCanvas((c) => {
    const left = wordsAgain({ ...c, edges: c.edges.filter((e) => e.id !== edgeId) }, new Set([edge.to]))
    back = left.back
    return left.doc
  })
  toast(back.length ? '已断开连线，改回只按文字画' : '已断开连线', {
    label: '撤销',
    run: () => patchCanvas((c) => (c.nodes.some((n) => n.id === edge.from) && c.nodes.some((n) => n.id === edge.to) && !c.edges.some((e) => e.from === edge.from && e.to === edge.to) ? { ...c, nodes: undoWords(c.nodes, back), edges: [...c.edges, edge] } : c), userId, doc.id),
  })
}

/** 给连线写字；清空就不显示 */
export const labelEdge = (edgeId: string, text: string) =>
  patchCanvas((c) => ({ ...c, edges: c.edges.map((e) => (e.id === edgeId ? { ...e, label: text.replace(/\s+/g, ' ').trim().slice(0, 24) || undefined } : e)) }))

export const beginLink = (id: string) => set({ linkFrom: id })
export const cancelLink = () => set({ linkFrom: null })

// ---- 排版 ----
/** 摆整齐。atOnce 时卡片一步到位，不分几帧慢慢挪 */
export function tidyUp(atOnce = false) {
  const doc = activeCanvas(get())
  if (doc.nodes.length < 2) return toast('至少有两张卡片才需要整理')
  const { userId } = get()
  const before = Object.fromEntries(doc.nodes.map((n) => [n.id, { x: n.x, y: n.y }]))
  const after = arrange(doc)
  const place = (pos: Record<string, { x: number; y: number }>, t = 1, from = pos) =>
    patchCanvas((c) => ({ ...c, nodes: c.nodes.map((n) => (pos[n.id] ? { ...n, x: lerp(from[n.id].x, pos[n.id].x, t), y: lerp(from[n.id].y, pos[n.id].y, t) } : n)) }), userId, doc.id)
  const fromView = currentView()
  const toView = fitView(doc.nodes.map((n) => ({ ...n, ...after[n.id] })), stageSize(), insets())
  if (atOnce) place(after)
  animate(380, (t) => {
    if (!atOnce) place(after, t, before)
    patchCanvas((c) => ({ ...c, view: { x: lerp(fromView.x, toView.x, t), y: lerp(fromView.y, toView.y, t), k: lerp(fromView.k, toView.k, t) } }), userId, doc.id)
  })
  toast('已按创作顺序排好', { label: '撤销', run: () => (stopAnimation(), place(before)) })
}

// ---- 画布文档 ----
export function openCanvas(id: string) {
  set((s) => {
    const space = s.spaces[s.userId]
    const gen = space.canvases.find((c) => c.id === id)?.nodes.find((n) => n.type === 'gen')?.id ?? null
    return { spaces: { ...s.spaces, [s.userId]: { ...space, activeId: id } }, selectedId: gen, selectedIds: [], targetGenId: gen, linkFrom: null }
  })
}

export function createCanvas() {
  const id = uid()
  set((s) => {
    const space = s.spaces[s.userId]
    const used = new Set(space.canvases.map((c) => c.name))
    let i = 1
    while (used.has(`空白画布 ${i}`)) i++
    const doc: CanvasDoc = { id, name: `空白画布 ${i}`, nodes: [], edges: [], view: null }
    return { spaces: { ...s.spaces, [s.userId]: { ...space, canvases: [...space.canvases, doc] } } }
  })
  openCanvas(id)
}

export const renameCanvas = (id: string, name: string) => name.trim() && patchCanvas((c) => ({ ...c, name: name.trim().slice(0, 24) }), undefined, id)

export function deleteCanvas(id: string) {
  const { userId, spaces } = get()
  const list = spaces[userId].canvases
  const at = list.findIndex((c) => c.id === id)
  if (list.length < 2 || at < 0) return
  const doc = list[at]
  if (spaces[userId].activeId === id) openCanvas(list[at === 0 ? 1 : at - 1].id)
  set((s) => ({ spaces: { ...s.spaces, [userId]: { ...s.spaces[userId], canvases: s.spaces[userId].canvases.filter((c) => c.id !== id) } } }))
  toast(`已删除「${doc.name}」`, {
    label: '撤销',
    run: () => set((s) => ({ spaces: { ...s.spaces, [userId]: { ...s.spaces[userId], canvases: s.spaces[userId].canvases.toSpliced(at, 0, doc) } } })),
  })
}

/** 空画布上的示例：先画角色，再用它画三视图 */
export const insertStarter = () => addWorkflow(FLOW_MAP.get('original-character')!)
