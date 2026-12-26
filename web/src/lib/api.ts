/**
 * 画布服务的全部接口，路径与字段见 API_CONTRACT.md。
 * 契约没写明的返回字段在这里统一收口：缺的给空值，不认识的如实报错，不编数据。
 */
import { lookOf, templateOf } from '../content/library'
import { toolOf, TOOLS, type Tool } from '../content/tools'
import { MODE_NAME, modesOf } from '../content/sharedModels'
import { tagOf, WORKFLOWS } from '../content/workflows'
import { STYLE_MAP } from '../content/styles'
import type { ApiChannel, CanvasDoc, CanvasNode, ChannelDraft, ChannelModel, ChatMessage, ChatReference, ChatSession, ComputeSource, Edge, FlowTag, GenMode, GenNode, GenResult, GpuState, GpuTimes, ImageSource, Job, JobStatus, Member, MemberBook, MyTemplate, ParamValues, Quota, Ratio, ReasoningEffort, StyleId, Suggestion, User, Wait, Work } from '../types'
import { uid } from './format'
import { ApiError, obj, request, type Json } from './http'
import { kindOf } from './models'
import { toParams, toParamValues } from './params'
import { tidyRefNames } from './refs'

// ---- 字段读取 ----
const str = (v: unknown, or = '') => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : or)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
/** 进度约定为 0–1，也接受百分数 */
const ratioOf = (v: unknown) => {
  const n = num(v)
  return n === null ? null : Math.min(1, Math.max(0, n > 1 ? n / 100 : n))
}
/** 毫秒时间戳，也接受秒和 ISO 字符串 */
function time(v: unknown): number | null {
  const n = num(v) ?? (typeof v === 'string' && v ? Date.parse(v) : NaN)
  return Number.isFinite(n) ? (n < 1e11 ? n * 1000 : n) : null
}
const RATIOS: Ratio[] = ['1:1', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9']
const toRatio = (v: unknown) => RATIOS.find((r) => r === v) ?? null
const toStyle = (v: unknown): StyleId => (typeof v === 'string' && Object.hasOwn(STYLE_MAP, v) ? (v as StyleId) : 'moss')

/** 列表必须真的是列表：格式不对时报错，不能当成空列表，否则会误以为用户没有数据 */
function list(json: Json, key: string, name: string): unknown[] {
  const v = json[key] ?? json.items
  if (!Array.isArray(v)) throw new ApiError(`服务器返回的${name}格式不对，缺少 ${key} 列表`)
  return v
}
const inner = (json: Json, key: string) => (key in json ? obj(json[key]) : json)

/** 成图地址可能直接给，也可能包在 asset、image、result、work 里 */
function imageUrl(v: unknown): string {
  if (typeof v === 'string') return v
  const o = obj(v)
  for (const key of ['url', 'imageUrl']) if (typeof o[key] === 'string' && o[key]) return o[key]
  for (const key of ['asset', 'image', 'result', 'work']) {
    const url = o[key] ? imageUrl(o[key]) : ''
    if (url) return url
  }
  return arr(o.images).length ? imageUrl(arr(o.images)[0]) : ''
}

// ---- 登录 ----
export async function login(username: string, password: string) {
  await request('POST', '/api/auth/login', { username, password }, { quiet401: true })
}

/** 当前有没有登录。正式网站把用户放在 data.user 里，未登录时 user 为 null */
export async function hasSession() {
  try {
    const json = await request('GET', '/api/auth/session', undefined, { quiet401: true })
    const data = obj(json.data)
    const user = obj(data.user ?? json.user ?? json)
    return Boolean(user.id || user.username)
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return false
    throw err
  }
}

export const logout = () => request('POST', '/api/auth/logout', {}, { quiet401: true })

/** 当前密码填错也是 401，不能当成登录过期 */
export const changePassword = (currentPassword: string, newPassword: string) => request('POST', '/api/auth/profile/password', { currentPassword, newPassword }, { quiet401: true })

/** 今天用了几张 */
export async function quota(): Promise<{ gpu: Quota; api: Quota }> {
  const q = inner(await request('GET', '/_studio/quota', undefined, { timeout: 15_000 }), 'quota')
  const read = (v: unknown): Quota => ({ used: num(obj(v).used) ?? 0, limit: num(obj(v).limit) })
  return { gpu: read(q.gpu), api: read(q.api) }
}

// ---- 账号管理（管理员） ----
function toBook(json: Json): MemberBook {
  const members = list(json, 'members', '成员').map((v): Member => {
    const o = obj(v)
    return {
      id: str(o.id), username: str(o.username), name: str(o.name) || str(o.username), role: o.role === 'admin' ? 'admin' : 'friend',
      status: o.status === 'active' || o.status === 'deleted' ? o.status : 'disabled', lastLoginAt: time(o.lastLoginAt),
      gpuDaily: num(o.gpuDaily), apiDaily: num(o.apiDaily), gpuToday: num(o.gpuToday) ?? 0, apiToday: num(o.apiToday) ?? 0, canvases: num(o.canvases) ?? 0, images: num(o.images) ?? 0,
    }
  })
  const { used, limit } = obj(json.monthly)
  return { members, monthly: num(limit) === null ? null : { used: num(used) ?? 0, limit: num(limit)! } }
}
const memberPath = (id: string) => `/_studio/admin/members/${encodeURIComponent(id)}`
/** 每个操作都返回最新的整份名单 */
export const members = async () => toBook(await request('GET', '/_studio/admin/members'))
export const createMember = async (body: Pick<Member, 'username' | 'name' | 'gpuDaily' | 'apiDaily'> & { password: string }) => toBook(await request('POST', '/_studio/admin/members', body, { timeout: 90_000 }))
export const updateMember = async (id: string, body: Partial<Pick<Member, 'name' | 'gpuDaily' | 'apiDaily'> & { password: string; status: 'active' | 'disabled' }>) => toBook(await request('PUT', memberPath(id), body, { timeout: 90_000 }))
export const deleteMember = async (id: string) => toBook(await request('DELETE', memberPath(id), undefined, { timeout: 90_000 }))
export const purgeMember = async (id: string) => toBook(await request('DELETE', `${memberPath(id)}/data`, undefined, { timeout: 180_000 }))
export const setMonthly = async (limit: number) => toBook(await request('PUT', '/_studio/admin/monthly', { limit }))

export async function me(): Promise<{ user: User; channels: ApiChannel[] }> {
  const json = await request('GET', '/_studio/me')
  const u = obj(json.user)
  const id = str(u.id)
  if (!id) throw new ApiError('服务器没有返回当前用户的信息')
  const username = str(u.username)
  // 只有明确写着 admin 才是管理员
  return { user: { id, username, name: str(u.displayName) || username || '我', role: u.role === 'admin' ? 'admin' : 'friend' }, channels: withPublicImages(json) }
}

// ---- 显卡 ----
export async function gpu(): Promise<{ gpu: GpuState; times: GpuTimes; waits: Record<string, Wait> }> {
  const json = await request('GET', '/_studio/gpu', undefined, { timeout: 15_000 })
  const g = inner(json, 'gpu')
  return { gpu: toGpu(g), times: { readyInSec: num(g.readyInSec), offInSec: num(g.offInSec) }, waits: Object.fromEntries(Object.entries(obj(json.waits)).map(([id, w]) => [id, toWait(w)])) }
}
/** 提前开机。started 为 false 表示已经有人开了 */
export const wakeGpu = async () => ({ started: (await request('POST', '/_studio/gpu/wake', {}, { timeout: 30_000 })).started !== false })
function toWait(v: unknown): Wait {
  const o = obj(v)
  const d = obj(o.download)
  return { ahead: num(o.ahead), etaSec: num(o.etaSec), late: o.late === true, download: o.download ? { done: num(d.done) ?? 0, total: num(d.total) ?? 0 } : null }
}
function toGpu(g: Json): GpuState {
  switch (g.kind) {
    case 'unavailable': return { kind: 'unavailable', reason: str(g.reason) || '显卡暂时开不了', retryInSec: num(g.retryInSec), canWake: g.canWake === true }
    case 'sleeping': return { kind: 'sleeping' }
    case 'waking': return { kind: 'waking', progress: ratioOf(g.progress), stage: str(g.stage) }
    case 'queued': return { kind: 'queued', ahead: num(g.ahead) }
    case 'generating': return { kind: 'generating', progress: ratioOf(g.progress), styleName: str(g.styleName) }
    case 'idle': return { kind: 'idle', sleepInSec: num(g.sleepInSec) }
    default: throw new ApiError('服务器返回的显卡状态不认识')
  }
}

// ---- 画布 ----
function toImage(v: unknown): ImageSource | null {
  const o = obj(v)
  if (o.kind === 'art' && obj(o.art).scene) return v as ImageSource
  if (o.kind === 'upload' && o.dataUrl) return v as ImageSource
  return o.kind === 'remote' && str(o.url) ? (v as ImageSource) : null
}
/** 以前放下来的卡片没记是哪个工作流：描述还是原样的认得出来，补上 */
const plain = (s: string) => s.replace(/@\s*\S+/g, '').replace(/\s+/g, '')
const FLOW_TEXT = new Map(WORKFLOWS.flatMap((w) => (w.base ? [] : w.cards.flatMap((c) => (c.prompt && c.mode ? [[plain(c.prompt), { tag: tagOf(w), mode: c.mode }] as const] : [])))))
function tagged(n: GenNode): GenNode {
  if (n.flow || n.tool) return n
  if (n.gallery?.name) return { ...n, flow: { id: n.gallery.id, name: n.gallery.name, kind: 'template' } }
  const official = n.gallery && templateOf(n.templateId)
  if (official) return { ...n, flow: { id: official.id, name: official.name, kind: 'template' } }
  const hit = n.source === 'shared' && FLOW_TEXT.get(plain(n.prompt))
  if (!hit || (n.mode !== 'edit' && n.mode !== hit.mode)) return n
  const mode = modesOf(n).includes(hit.mode) ? hit.mode : n.mode
  return { ...n, flow: hit.tag, mode }
}
const toTool = (v: unknown) => (typeof v === 'string' && v in TOOLS ? (v as Tool) : undefined)
function toResult(v: unknown): GenResult | null {
  const o = obj(v)
  return str(o.url) ? { jobId: str(o.jobId), url: str(o.url), styleId: toStyle(o.styleId), tool: toTool(o.tool), templateId: str(o.templateId) || undefined, ratio: toRatio(o.ratio) ?? '1:1', prompt: str(o.prompt), ...(typeof o.before === 'string' && { before: o.before }) } : null
}
function toNode(v: unknown): CanvasNode[] {
  const o = obj(v)
  const base = { id: str(o.id), x: num(o.x) ?? 0, y: num(o.y) ?? 0 }
  if (!base.id) return []
  if (o.type === 'text') return [{ ...o, ...base, type: 'text', title: str(o.title), text: str(o.text) }]
  if (o.type === 'ref') return [{ ...o, ...base, type: 'ref', name: str(o.name, '参考图'), image: toImage(o.image), weight: num(o.weight) ?? 60, mask: str(o.mask) || undefined, feather: num(o.feather) ?? 0 }]
  if (o.type !== 'gen') return []
  const flow = obj(o.flow)
  return [tagged({ ...o, ...base, type: 'gen', flow: str(flow.name) ? (flow as unknown as FlowTag) : undefined, polishedFrom: str(o.polishedFrom) || undefined, styleId: toStyle(o.styleId), templateId: str(o.templateId) || undefined, tool: toTool(o.tool), factor: o.factor === 4 ? 4 : o.factor === 2 ? 2 : undefined, source: str(o.source, 'shared'), ratio: toRatio(o.ratio) ?? '1:1', mode: typeof o.mode === 'string' && Object.hasOwn(MODE_NAME, o.mode) ? (o.mode as GenMode) : undefined, modeLocked: o.modeLocked === true, outRatio: toRatio(o.outRatio) ?? undefined, prompt: str(o.prompt), useLinkedText: o.useLinkedText !== false, params: toParamValues(o.params), result: toResult(o.result), history: Array.isArray(o.history) ? o.history.flatMap((x) => toResult(x) ?? []) : undefined, jobId: str(o.jobId) || null, jobIds: Array.isArray(o.jobIds) ? o.jobIds.filter((x) => typeof x === 'string') : undefined, count: o.count === 2 || o.count === 4 ? o.count : undefined })]
}
function toCanvas(v: unknown): CanvasDoc[] {
  const o = obj(v)
  const id = str(o.id)
  if (!id) return []
  const view = obj(o.view)
  const k = num(view.k)
  // 保留不认识的字段，存回去时不丢
  return [tidyRefNames({ ...o, id, name: str(o.name, '未命名画布'), nodes: arr(o.nodes).flatMap(toNode), edges: arr(o.edges) as Edge[], view: k ? { x: num(view.x) ?? 0, y: num(view.y) ?? 0, k } : null })]
}

export const canvases = async () => list(await request('GET', '/_studio/canvases'), 'canvases', '画布').flatMap(toCanvas)
/** 返回服务器认定的画布 ID：它可能不采用前端生成的那个 */
export async function createCanvas(doc: CanvasDoc) {
  return str(inner(await request('POST', '/_studio/canvases', doc), 'canvas').id) || doc.id
}
export const saveCanvas = (doc: CanvasDoc, keepalive = false) => request('PUT', `/_studio/canvases/${encodeURIComponent(doc.id)}`, doc, { keepalive, timeout: 60_000 })
export const deleteCanvas = (id: string) => request('DELETE', `/_studio/canvases/${encodeURIComponent(id)}`)

export async function uploadAsset(filename: string, dataUrl: string) {
  const asset = inner(await request('POST', '/_studio/assets', { filename, dataUrl }, { timeout: 120_000 }), 'asset')
  const id = str(asset.id)
  const url = str(asset.url)
  if (!id || !url) throw new ApiError('图片传上去了，但服务器没有返回地址')
  return { id, url }
}

/** 图片的分辨率、大小和格式，由服务器读原图得出，不用把几兆的原图传过来 */
export interface ImageInfo { width: number; height: number; bytes: number; format: string }
export async function imageInfo(url: string): Promise<ImageInfo> {
  const o = await request('GET', `${url}?info=1`)
  return { width: num(o.width) ?? 0, height: num(o.height) ?? 0, bytes: num(o.bytes) ?? 0, format: str(o.format) }
}

// ---- 任务与作品 ----
const STATUS: Record<string, JobStatus> = {
  queued: 'queued', pending: 'queued', waking: 'queued', running: 'running', processing: 'running', generating: 'running',
  done: 'done', completed: 'done', succeeded: 'done', failed: 'failed', error: 'failed', cancelled: 'cancelled', canceled: 'cancelled',
}
function toJob(v: unknown): Job[] {
  const o = obj(v)
  const id = str(o.id)
  if (!id) return []
  const status = STATUS[str(o.status)]
  return [{
    id, canvasId: str(o.canvasId), nodeId: str(o.nodeId), styleId: toStyle(o.styleId), tool: toolOf(str(o.modelLabel)), templateId: str(o.templateId) || undefined, source: str(o.source, 'shared'), prompt: str(o.prompt), ratio: toRatio(o.ratio),
    status: status ?? 'failed', progress: ratioOf(o.progress) ?? 0, ahead: num(o.ahead), etaSec: num(o.etaSec), late: o.late === true, url: imageUrl(o),
    error: str(obj(o.error).message) || str(o.error) || (status ? '' : `服务器返回了不认识的任务状态「${str(o.status, '空')}」`),
    createdAt: time(o.createdAt) ?? Date.now(), finishedAt: time(o.finishedAt),
  }]
}

export interface JobRequest {
  canvasId: string
  nodeId: string
  styleId: StyleId
  /** 用了模板库的模板时才带：ComfyUI 官方模板编号 */
  templateId?: string
  /** shared = 共享显卡；其余为 `渠道ID::模型ID`。公益模型由服务器在同名模型的接口之间轮换 */
  source: ComputeSource
  /** 模型参数，只有服务器说支持的才带 */
  params?: ParamValues
  ratio: Ratio
  prompt: string
  /** 旧任务不带，服务器按原来的参考重绘 */
  mode?: GenMode | Tool
  /** 图生图另选的出图比例，不带就跟参考图一样 */
  outRatio?: Ratio
  /** 放大几倍 */
  factor?: number
  /** weight 0–100 */
  /** 站内的图可以直接给地址，不用先转存 */
  references: { assetId?: string; url?: string; weight: number }[]
  maskAssetId?: string
  feather?: number
  /** 一次出几张，不带就是 1 */
  count?: number
}

/** 新的在前 */
export const jobs = async () => list(await request('GET', '/_studio/jobs'), 'jobs', '任务').flatMap(toJob).sort((a, b) => b.createdAt - a.createdAt)
export async function submitJob(body: JobRequest): Promise<{ jobs: Job[]; warning: string }> {
  // 返回里没带的字段用刚提交的补上
  const source = body.source.startsWith('public-image::') ? body.source.slice('public-image::'.length) : body.source
  const payload = { ...body, source, parameters: body.params }
  const json = await request('POST', '/_studio/jobs', payload, { timeout: 90_000 })
  const jobs = (Array.isArray(json.jobs) ? json.jobs : [inner(json, 'job')]).flatMap((j) => toJob({ ...body, status: 'queued', ...obj(j) }))
  if (!jobs.length) throw new ApiError('服务器没有返回任务编号，不能确定有没有提交成功')
  return { jobs, warning: str(json.warning) }
}
export const cancelJob = (id: string) => request('POST', `/_studio/jobs/${encodeURIComponent(id)}/cancel`, {})

const titleOf = (prompt: string) => prompt.split(/[，。；,;！!\n]/)[0].slice(0, 14).replace(/[：:\s]+$/, '')
function toWork(v: unknown): Work[] {
  const o = obj(v)
  const id = str(o.id)
  const url = imageUrl(o)
  const prompt = str(o.prompt)
  if (!id || !url) return []
  const model = str(o.modelLabel)
  // 在节点编辑器等别处画的图，没有画风
  const look = typeof o.styleId === 'string' && Object.hasOwn(STYLE_MAP, o.styleId) ? lookOf({ styleId: o.styleId as StyleId, templateId: str(o.templateId) || undefined, tool: toolOf(model) }).name : model
  return [{ id, jobId: str(o.jobId) || null, title: str(o.title) || titleOf(prompt) || look || '未命名', look, prompt, url, ratio: toRatio(o.ratio), createdAt: time(o.createdAt) ?? Date.now(), starred: o.starred === true, expiresAt: time(o.expiresAt) }]
}
export type WorksView = 'all' | 'starred' | 'trash'
/** 一次取一页，新的在前；next 是下一页的位置，没有更多时为空 */
export async function worksPage({ view = 'all', q = '', cursor = '' }: { view?: WorksView; q?: string; cursor?: string } = {}) {
  const query = new URLSearchParams(Object.entries({ view: view === 'all' ? '' : view, q, cursor }).filter(([, v]) => v)).toString()
  const json = await request('GET', `/_studio/works${query && `?${query}`}`)
  const items = list(json, 'works', '作品').flatMap(toWork)
  return { items, total: num(json.total) ?? items.length, next: str(json.next) }
}
export const works = async () => (await worksPage()).items
export const updateWorks = (ids: string[], what: { starred?: boolean; deleted?: boolean }) => request('POST', '/_studio/works/update', { ids, ...what })

// ---- 我的模板 ----
/** 公益模型在页面上的编号多一段前缀，存进模板时去掉 */
const PUBLIC = 'public-image::'
export interface MyLibrary { templates: MyTemplate[]; stars: string[] }
function toLibrary(json: Json): MyLibrary {
  return {
    templates: list(json, 'templates', '我的模板').flatMap((v) => {
      const o = obj(v)
      const c = obj(o.card)
      const id = str(o.id)
      if (!id) return []
      const source = str(c.source, 'shared')
      return [{
        id, name: str(o.name, '未命名'), mine: o.mine === true, shared: o.shared === true, preview: str(o.preview),
        card: {
          styleId: toStyle(c.styleId), templateId: str(c.templateId) || undefined, source: source.startsWith('public:') ? PUBLIC + source : source,
          mode: typeof c.mode === 'string' && Object.hasOwn(MODE_NAME, c.mode) ? (c.mode as GenMode) : undefined,
          ratio: toRatio(c.ratio) ?? '1:1', outRatio: toRatio(c.outRatio) ?? undefined, prompt: str(c.prompt), params: toParamValues(c.params), needsRef: c.needsRef === true,
        },
      }]
    }),
    stars: arr(json.stars).filter((x): x is string => typeof x === 'string'),
  }
}
/** 每个操作都返回最新的整份 */
export const myLibrary = async () => toLibrary(await request('GET', '/_studio/my-templates'))
export const saveMyTemplate = async (body: { name: string; shared: boolean; image: string; card: MyTemplate['card'] }) =>
  toLibrary(await request('POST', '/_studio/my-templates', { ...body, card: { ...body.card, source: body.card.source.replace(PUBLIC, '') } }, { timeout: 60_000 }))
export const updateMyTemplate = async (id: string, body: { name?: string; shared?: boolean }) => toLibrary(await request('PUT', `/_studio/my-templates/${encodeURIComponent(id)}`, body))
export const deleteMyTemplate = async (id: string) => toLibrary(await request('DELETE', `/_studio/my-templates/${encodeURIComponent(id)}`))
export const starTemplate = async (id: string, on: boolean) => toLibrary(await request('PUT', '/_studio/template-stars', { id, on }))

// ---- 会话 ----
function toMessage(v: unknown): ChatMessage[] {
  const o = obj(v)
  if (o.role !== 'user' && o.role !== 'assistant') return []
  const m = { ...o, id: str(o.id) || uid(), role: o.role, text: str(o.text) || str(o.content), suggestions: toSuggestions(o.suggestions) } as ChatMessage
  // 刷新前还在等的回复不会再继续，写明是中断的
  return [m.streaming ? { ...m, streaming: false, failed: true, text: '页面刷新或关闭了，这条回复没有写完' } : m]
}
function toSession(v: unknown): ChatSession[] {
  const o = obj(v)
  return str(o.id) ? [{ id: str(o.id), title: str(o.title) || '新会话', updatedAt: time(o.updatedAt) ?? time(o.createdAt) ?? Date.now(), messages: [], load: 'todo' }] : []
}
export const sessions = async () => list(await request('GET', '/_studio/sessions'), 'sessions', '会话').flatMap(toSession)
export async function sessionMessages(id: string): Promise<ChatMessage[]> {
  return list(inner(await request('GET', `/_studio/sessions/${encodeURIComponent(id)}`), 'session'), 'messages', '会话内容').flatMap(toMessage)
}
export async function createSession(title: string) {
  const id = str(inner(await request('POST', '/_studio/sessions', { title }), 'session').id)
  if (!id) throw new ApiError('服务器没有返回会话编号')
  return id
}
export const saveSession = ({ id, title, messages }: ChatSession, keepalive = false) =>
  request('PUT', `/_studio/sessions/${encodeURIComponent(id)}`, { title, messages }, { keepalive })

// ---- 模板 ----
const ids = (json: Json) => list(json, 'ids', '模板').filter((x): x is string => typeof x === 'string')
export const templateIds = async () => ids(await request('GET', '/_studio/templates'))
export const saveTemplateIds = (value: string[], keepalive = false) => request('PUT', '/_studio/templates', { ids: value }, { keepalive })
export const pickTemplates = async (need: string, templates: { id: string; name: string; intro: string }[]) =>
  ids(await request('POST', '/_studio/templates/pick', { need, templates }, { timeout: 120_000 }))

// ---- 对话 ----
export interface ChatRequest {
  sessionId: string
  text: string
  modelKey: string
  reasoningEffort: ReasoningEffort
  /** data URL */
  images: string[]
  references: ChatReference[]
}
const toSuggestions = (v: unknown): Suggestion[] =>
  arr(v).flatMap((x, i) => {
    const text = typeof x === 'string' ? x : str(obj(x).text)
    return text.trim() ? [{ id: str(obj(x).id) || uid(), label: str(obj(x).label) || `建议 ${i + 1}`, text }] : []
  })
/** 开着深度思考时回复会比较慢 */
export async function chat(body: ChatRequest) {
  const json = await request('POST', '/_studio/chat', body, { timeout: 300_000 })
  const reply = { text: str(json.text).trim(), suggestions: toSuggestions(json.suggestions) }
  if (!reply.text && !reply.suggestions.length) throw new ApiError('模型没有返回内容，请再试一次')
  return reply
}
/** 助手的一轮：模型要么回一段话，要么要求用工具。工具在这边的画布上执行，结果随下一轮带回去 */
export interface AgentTool { name: string; description: string; parameters: Json }
export interface AgentCall { id: string; name: string; args: Json | null }
export interface AgentTurn { /** 模型这一轮的原文，下一轮照原样带回 */ raw: unknown[]; results: { id: string; output: string }[] }
export interface AgentRequest {
  modelKey: string
  reasoningEffort: ReasoningEffort
  system: string
  messages: { role: 'user' | 'assistant'; text: string; images?: string[] }[]
  tools: AgentTool[]
  turns: AgentTurn[]
  protocol: string
}
export async function agentTurn(body: AgentRequest): Promise<{ text: string; calls: AgentCall[]; raw: unknown[]; protocol: string }> {
  const o = await request('POST', '/_studio/agent', body, { timeout: 200_000 })
  const calls = arr(o.calls).flatMap((x) => {
    const c = obj(x)
    return str(c.id) && str(c.name) ? [{ id: str(c.id), name: str(c.name), args: c.args && typeof c.args === 'object' ? obj(c.args) : null }] : []
  })
  return { text: str(o.text).trim(), calls, raw: arr(o.raw), protocol: str(o.protocol) }
}
export async function polish(body: { text: string; styleName: string; modelKey: string; /** 画新图、照图重画还是只改一处 */ task: 'draw' | 'restyle' | 'edit'; images: string[] }) {
  const text = str((await request('POST', '/_studio/polish', body, { timeout: 120_000 })).text).trim()
  if (!text) throw new ApiError('模型没有返回内容，请再试一次')
  return text
}

// ---- 接口设置 ----
function toModel(v: unknown, kind: ChannelModel['kind']): ChannelModel[] {
  const m = typeof v === 'string' ? { id: v } : obj(v)
  const id = str(m.id).trim()
  const params = toParams(m.params ?? m.parameters)
  // 能力没有明确确认时一律按“没有”
  return id ? [{ id, label: str(m.label).trim() || id, kind: m.kind === 'image' || m.kind === 'chat' ? m.kind : kind, enabled: m.enabled === true, supportsTools: m.supportsTools === true, supportsImageInput: m.supportsImageInput === true, supportsReasoning: m.supportsReasoning === true, ...(params && { params }) }] : []
}
/** 公益生图由服务器按模型名汇总。页面只看模型名，提交时用服务器给的模型编号 */
function withPublicImages(json: Json): ApiChannel[] {
  const channels = arr(json.channels).map(toChannel)
  if (!Array.isArray(json.imageModels)) return channels
  const models = json.imageModels.flatMap((raw) => {
    const m = obj(raw)
    if (m.scope !== 'public' || m.kind !== 'image') return []
    const id = str(m.source) || str(m.id)
    const params = toParams(m.params ?? m.parameters)
    return id ? [{ id, label: str(m.label).trim() || id, kind: 'image' as const, enabled: true, supportsTools: false, supportsImageInput: false, supportsReasoning: false, ...(params && { params }) }] : []
  })
  // 只有管理员收得到原样的公益生图接口，留着给设置页管理
  const rest = channels.map((c): ApiChannel => (c.scope === 'public' && kindOf(c.protocol) === 'image' ? { ...c, raw: true } : c))
  return models.length ? [{ id: 'public-image', scope: 'public', name: '公益模型', protocol: 'openai-images', baseUrl: '', hasApiKey: true, enabled: true, models }, ...rest] : rest
}

function toChannel(v: unknown): ApiChannel {
  const o = obj(v)
  const protocol = o.protocol === 'openai-images' || o.protocol === 'openai-chat' ? o.protocol : 'openai-responses'
  // 逐项列出：万一服务器误带了密钥，也不会留在页面里
  return { id: str(o.id), scope: o.scope === 'public' ? 'public' : 'personal', name: str(o.name), protocol, baseUrl: str(o.baseUrl), hasApiKey: o.hasApiKey === true, enabled: o.enabled !== false, models: arr(o.models).flatMap((m) => toModel(m, kindOf(protocol))) }
}
/** 没有重新填写的密钥不发，免得把服务器上已保存的覆盖成空 */
const keyPart = (key?: string) => (key?.trim() ? { apiKey: key.trim() } : {})
const channelBody = (c: ApiChannel | ChannelDraft) => ({
  name: c.name.trim(), protocol: c.protocol, enabled: c.enabled, models: c.models,
  // 公共接口可能不返回地址，没有就不带
  ...(c.baseUrl.trim() ? { baseUrl: c.baseUrl.trim() } : {}),
  ...keyPart('apiKey' in c ? c.apiKey : ''),
})
export const channels = async () => withPublicImages(await request('GET', '/_studio/channels'))
export const createChannel = (c: ChannelDraft) => request('POST', '/_studio/channels', { ...channelBody(c), scope: c.scope })
export const saveChannel = (c: ApiChannel | ChannelDraft) => request('PUT', `/_studio/channels/${encodeURIComponent(c.id)}`, channelBody(c))
export const deleteChannel = (id: string) => request('DELETE', `/_studio/channels/${encodeURIComponent(id)}`)

const probeBody = (c: ChannelDraft, saved: boolean) => ({ ...(saved ? { channelId: c.id } : {}), baseUrl: c.baseUrl.trim(), protocol: c.protocol, ...keyPart(c.apiKey) })
/** 带上 model 时服务器会真让它调一次工具，慢的接口要等半分钟以上 */
export async function testChannel(c: ChannelDraft, saved: boolean, signal: AbortSignal, model?: string) {
  const { ok, message, supportsTools } = await request('POST', '/_studio/channels/test', { ...probeBody(c, saved), ...(model && { model }) }, { signal, timeout: 280_000 })
  // 没连上时服务器回的也是 200，看 ok 才知道
  if (ok === false) throw new ApiError(str(message) || '没有连上接口')
  return { text: str(message) || '连通正常', tools: typeof supportsTools === 'boolean' ? supportsTools : undefined }
}
export async function fetchModels(c: ChannelDraft, saved: boolean, signal: AbortSignal): Promise<ChannelModel[]> {
  const raw = list(await request('POST', '/_studio/channels/fetch-models', probeBody(c, saved), { signal }), 'models', '模型')
  const kind = kindOf(c.protocol)
  const found = new Map(raw.flatMap((m) => toModel(m, kind)).filter((m) => m.kind === kind).map((m) => [m.id, m]))
  if (!found.size) throw new ApiError(raw.length ? `接口有返回，但没有可用的${kind === 'chat' ? '对话' : '生图'}模型` : '接口返回的模型列表是空的')
  return [...found.values()]
}

// ---- 管理员 ----
/** 只要这张卡的节点图，不提交；参考图会先传到编辑器那边 */
export async function editorGraph(body: JobRequest): Promise<Record<string, unknown>> {
  const json = await request('POST', '/_studio/admin/editor-graph', { ...body, parameters: undefined }, { timeout: 90_000 })
  const graph = obj(json.graph)
  if (!Object.keys(graph).length) throw new ApiError('服务器没有返回节点图')
  return graph
}
/** 高级节点编辑器的一次性跳转：提交到哪里、带哪些表单字段 */
export async function comfyHandoff(): Promise<{ action: string; fields: Record<string, string> }> {
  const json = await request('POST', '/_studio/admin/comfy-handoff', {})
  const address = str(json.action) || str(json.url) || str(json.submitUrl) || str(json.target_url)
  const code = str(json.code) || str(json.ticket) || str(json.token)
  if (!address || !code) throw new ApiError('服务器没有返回跳转码或提交地址')
  const action = new URL(address, location.href)
  if (action.protocol !== 'https:' && action.protocol !== 'http:') throw new ApiError('服务器返回的提交地址不能打开')
  return { action: action.href, fields: { code } }
}
