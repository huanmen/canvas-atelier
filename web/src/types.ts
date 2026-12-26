import type { Tool } from './content/tools'

/** 全局领域类型。字段命名与 DESIGN_SPEC.md 中的接口契约保持一致。 */

export type UserId = string
export type Role = 'admin' | 'friend'
export type Theme = 'light' | 'dark'

export interface User {
  id: UserId
  username: string
  /** 显示名 */
  name: string
  role: Role
}

/** 每天张数；null 是不限 */
export type DailyLimit = number | null
export interface Member {
  id: UserId
  username: string
  name: string
  role: Role
  /** deleted：不能登录，作品还留着 */
  status: 'active' | 'disabled' | 'deleted'
  lastLoginAt: number | null
  gpuDaily: DailyLimit
  apiDaily: DailyLimit
  gpuToday: number
  apiToday: number
  canvases: number
  images: number
}
export interface MemberBook {
  members: Member[]
  /** 显卡每月总额度，读不到是 null */
  monthly: { used: number; limit: number } | null
}
export interface Quota {
  used: number
  limit: DailyLimit
}

export type Ratio = '1:1' | '3:4' | '2:3' | '9:16' | '4:3' | '3:2' | '16:9'
/** i2i 换画风、重新构图；edit 以原图为底只改一处；redraw 是 MOSS 按参考强度的图生图。没有这一项的旧画布按 redraw 画 */
export type GenMode = 't2i' | 'i2i' | 'edit' | 'redraw' | 'pose' | 'line'

export type StyleId =
  | 'portrait'
  | 'product'
  | 'poster'
  | 'cinema'
  | 'character'
  | 'ink'
  | 'anime-avatar'
  | 'anime-scene'
  | 'moss'
  | 'qwen'
  | 'klein'
  | 'zimage'
  | 'anima'

export type SceneId = Exclude<StyleId, 'qwen' | 'klein' | 'zimage' | 'anima'> | 'jiangnan'
export type Mood = 'rain' | 'snow' | 'night' | 'dusk' | 'petal' | 'umbrella' | 'jiangnan'

/** 一幅画的“配方”：同样的配方永远画出同一张画，因此只存配方、不存大图 */
export interface ArtSpec {
  scene: SceneId
  seed: number
  ratio: Ratio
  mood: Mood[]
  /** 海报主字，从提示词里读出 */
  word?: string
}

export type ImageSource =
  /** 内置示意图，在浏览器里现画；参与生图或对话时会换成真实图片再发出 */
  | { kind: 'art'; art: ArtSpec }
  /** 刚从本机读出来，还没上传 */
  | { kind: 'upload'; dataUrl: string; width: number; height: number }
  /** 已经在服务器上。作品直接拿来当参考图时没有 assetId，提交生图前补传 */
  | { kind: 'remote'; url: string; assetId?: string; width?: number; height?: number }

/** shared = 共享显卡；其余为 `渠道ID::模型ID` */
export type ComputeSource = string

export type ChannelProtocol = 'openai-responses' | 'openai-chat' | 'openai-images'
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high'
export type ModelKind = 'chat' | 'image'

export type ParamValue = string | number | boolean
export type ParamValues = Record<string, ParamValue>
/** 生图模型的一个可调参数，由服务器给出。没有 default 时显示「默认」，不提交这一项 */
export type ModelParam = { key: string; label: string } & (
  | { type: 'select'; options: { value: ParamValue; label: string }[]; default?: ParamValue }
  | { type: 'number'; min?: number; max?: number; step?: number; default?: number }
  | { type: 'boolean'; default?: boolean }
)

export interface ChannelModel {
  id: string
  label: string
  kind: ModelKind
  enabled: boolean
  /** 工具调用。没有得到明确确认时为 false */
  supportsTools: boolean
  /** 识图 */
  supportsImageInput: boolean
  supportsReasoning: boolean
  /** 可调参数。服务器没提到时没有这一项 */
  params?: ModelParam[]
}

export interface ApiChannel {
  id: string
  /** 管理员看到的公益生图接口原样，只用来管理。选模型用的是服务器汇总好的那份 */
  raw?: true
  scope: 'public' | 'personal'
  name: string
  protocol: ChannelProtocol
  baseUrl: string
  /** 密钥只存在服务器上，前端只知道有没有配置 */
  hasApiKey: boolean
  enabled: boolean
  models: ChannelModel[]
}

/** 正在填写的接口。apiKey 只在用户重新填写时才有内容，保存后立即丢弃 */
export interface ChannelDraft extends ApiChannel {
  apiKey: string
}

interface NodeBase {
  id: string
  x: number
  y: number
  /** 同一套工作流放下来的卡片编号相同，一起移动、一起删除 */
  group?: string
}

export interface TextNode extends NodeBase {
  type: 'text'
  title: string
  text: string
}

export interface RefNode extends NodeBase {
  type: 'ref'
  name: string
  /** 名字是用户自己改的，整理旧文件名时不动它 */
  named?: boolean
  image: ImageSource | null
  weight: number
  /** 前面的生图卡自动送来的那张图的地址。用户自己换过图就对不上了，不再自动换 */
  auto?: string
  /** 「作为下次编辑」接出来的输出结果卡：每次画完都换成最新那张 */
  output?: true
  /** 涂抹蒙版的地址，白色表示要改的地方。刚涂完还没传好时是 data URL */
  mask?: string
  /** 边缘羽化像素，只作用在选区内部 */
  feather?: number
}

/** 生图卡上的成图，连同它出图时用的设定 */
export interface GenResult {
  jobId: string
  url: string
  styleId: StyleId
  tool?: Tool
  templateId?: string
  ratio: Ratio
  prompt: string
  /** 改图、放大时用来对比的原图；不是改图时为空。以前的成图没有这一项 */
  before?: string
}

/** 卡片是从哪个工作流或模板放下来的。有这一项时名字和作画方式固定，只能换模型 */
export interface FlowTag {
  id: string
  name: string
  kind: 'flow' | 'template'
  /** 空卡片上画哪幅小插图 */
  scene?: Scene
  /** 版式固定，画幅不能改 */
  lockRatio?: true
  /** 内容由使用者自己写的基础工作流，可以存成模板 */
  base?: true
}
export type Scene = 'draw' | 'restyle' | 'edit' | 'pose' | 'line' | 'turnaround' | 'faces' | 'comic' | 'upscale' | 'cutout' | 'poster' | 'product' | 'photo' | 'scenery' | 'anime'

export interface GenNode extends NodeBase {
  type: 'gen'
  styleId: StyleId
  /** 用的是模板库里的哪个官方模板；没有就按画风画 */
  templateId?: string
  /** 描述来自模板库的哪一条，换译文时用。name 是卡片上显示的模板名，换过画风后就不再显示 */
  gallery?: { id: string; name?: string }
  flow?: FlowTag
  /** AI 润色之前的描述，用来撤回 */
  polishedFrom?: string
  /** 有这一项时是放大或抠图卡：只要一张图，不写描述 */
  tool?: Tool
  /** 放大几倍 */
  factor?: 2 | 4
  source: ComputeSource
  /** 外部生图时选中的模型，格式 `渠道ID::模型ID` */
  imageModelKey?: string
  /** 在卡片上选过的模型参数。换模型时保留，提交时只带当前模型支持的 */
  params?: ParamValues
  ratio: Ratio
  /** 作画方式，各模型能选哪些见 sharedModels.ts。旧卡片没有这一项 */
  mode?: GenMode
  /** 图生图另选的出图比例，没有就跟参考图一样 */
  outRatio?: Ratio
  /** 接上参考图之前按文字画的设定，改回去时用 */
  textWay?: Pick<GenNode, 'styleId' | 'templateId' | 'mode' | 'outRatio'>
  /** 用户亲手选过模式后，连上参考图时不再自动换 */
  modeLocked?: boolean
  prompt: string
  /** 是否把连入的文本卡内容叠加进画面描述 */
  useLinkedText: boolean
  /** 卡片上正显示的那一张 */
  result: GenResult | null
  /** 画过的每一张，新的在前，包括正显示的。以前的卡片没有这一项 */
  history?: GenResult[]
  /** 改图、放大时用来对比的原图地址 */
  compareUrl?: string
  /** 当前（或最近一次）任务。一次出几张时是第一张 */
  jobId: string | null
  /** 最近一次提交的全部任务。以前的卡片没有这一项 */
  jobIds?: string[]
  /** 一次出几张，没有就是 1 */
  count?: 2 | 4
}

export type CanvasNode = TextNode | RefNode | GenNode

export interface Edge {
  id: string
  from: string
  to: string
  /** 连线上写的字。工作流放下来时是它的名字，可以改 */
  label?: string
}

export interface Viewport {
  x: number
  y: number
  k: number
}

export interface CanvasDoc {
  id: string
  name: string
  nodes: CanvasNode[]
  edges: Edge[]
  view: Viewport | null
}

export interface Work {
  id: string
  jobId: string | null
  title: string
  /** 画风或模型的名字；在别处画的图没有 */
  look: string
  prompt: string
  url: string
  ratio: Ratio | null
  createdAt: number
  starred: boolean
  /** 在回收站里时，什么时候彻底删除 */
  expiresAt: number | null
}

/** 使用者自己存下的模板 */
export interface MyTemplate {
  id: string
  name: string
  mine: boolean
  /** 管理员设成了所有人可用 */
  shared: boolean
  preview: string
  card: TemplateCard
}
export type TemplateCard = Pick<GenNode, 'styleId' | 'templateId' | 'source' | 'mode' | 'ratio' | 'outRatio' | 'prompt' | 'params'> & { needsRef: boolean }

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface Job {
  id: string
  canvasId: string
  nodeId: string
  styleId: StyleId
  tool?: Tool
  templateId?: string
  source: ComputeSource
  prompt: string
  ratio: Ratio | null
  status: JobStatus
  /** 0–1 */
  progress: number
  /** 前面还有几个；服务器没给时为 null */
  ahead: number | null
  /** 外部接口的任务大约还要多少秒。共享显卡的跟着显卡状态一起来，见 Wait */
  etaSec: number | null
  late: boolean
  /** 成图地址，完成前为空 */
  url: string
  /** 失败原因 */
  error: string
  createdAt: number
  finishedAt: number | null
}

/** GPU 状态。数字为 null 表示服务器没有给 */
export type GpuState =
  /** 用不了：只锁显卡上的模型，外部接口照常 */
  | { kind: 'unavailable'; reason: string; retryInSec: number | null; canWake: boolean }
  | { kind: 'sleeping' }
  | { kind: 'waking'; progress: number | null; stage: string }
  | { kind: 'queued'; ahead: number | null }
  | { kind: 'generating'; progress: number | null; styleName: string }
  | { kind: 'idle'; sleepInSec: number | null }
export type GpuKind = GpuState['kind']

/** 还要多久能用；没人用的话还有多久关机。没有给时为 null */
export interface GpuTimes {
  readyInSec: number | null
  offInSec: number | null
}
/** 一个没画完的任务还要等多久 */
export interface Wait {
  ahead: number | null
  etaSec: number | null
  /** 已经超过平常的用时 */
  late: boolean
  /** 不常用的模型第一次用到，正在下载，单位 GB */
  download: { done: number; total: number } | null
}

export interface Suggestion {
  id: string
  label: string
  text: string
}

/** 随对话一起交给模型的画布节点 */
export interface ChatReference {
  nodeId: string
  /** 文字里 @ 后面的短名 */
  label: string
  /** 文本卡正文；参考图、成图的文字说明 */
  text: string
  /** 参考图或成图本身，data URL */
  image?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  suggestions: Suggestion[]
  /** 分镜类回复可一次铺成多张文本卡 */
  storyboard?: boolean
  /** 还在等回复 */
  streaming?: boolean
  /** 没有成功，text 是原因 */
  failed?: boolean
  images?: string[]
  /** 这条消息引用的画布节点，只用于显示 */
  references?: { nodeId: string; type: CanvasNode['type']; label: string }[]
  /** 助手在画布上做过的事，一步一行 */
  steps?: { text: string; ok: boolean }[]
  /** 助手准备好、等用户点「开始生成」的卡片 */
  drawIds?: string[]
  /** 「帮我选模板」筛出来的模板，由用户自己决定勾不勾 */
  templateIds?: string[]
}

export interface ChatSession {
  id: string
  title: string
  messages: ChatMessage[]
  updatedAt: number
  /** 只在本机，服务器上还没有。说第一句话时才创建 */
  local?: boolean
  /** 服务器上的消息还没读到本机；没有这一项表示已经读好 */
  load?: 'todo' | 'loading' | 'failed'
  loadError?: string
}

/** 一个账号的全部会话 */
export interface ChatBook {
  sessions: ChatSession[]
  activeId: string
}
