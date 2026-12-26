/** 全局状态。画布、作品、任务、会话、模板都来自服务器，这里只是当前账号的一份工作副本。 */
import { create } from 'zustand'
import type { MyLibrary, WorksView } from '../lib/api'
import { uid } from '../lib/format'
import { notifyState, type NotifyState } from '../lib/notify'
import type { Mention } from '../lib/refs'
import type { ApiChannel, CanvasDoc, ChatBook, ChatSession, GpuState, GpuTimes, Job, ModelKind, ReasoningEffort, Theme, User, UserId, Wait, Work } from '../types'

export interface Space {
  canvases: CanvasDoc[]
  activeId: string
  works: Work[]
  channels: ApiChannel[]
  chatModelKey: string
  /** AI 润色用的模型，空着就和 AI 助手用同一个 */
  polishModelKey: string
  reasoningEffort: ReasoningEffort
  /** 已勾选的提示词模板 */
  templateIds: string[]
}

/** 还没发出去的对话内容，切换标签页时不丢，不写入存储 */
export interface ChatDraft {
  text: string
  images: string[]
  mentions: Mention[]
}
export const EMPTY_DRAFT: ChatDraft = { text: '', images: [], mentions: [] }

/** 画布上的一张图，和能说明它的几句话 */
export interface Picture {
  url: string
  name: string
  prompt?: string
  model?: string
  createdAt?: number
}

export type DialogState =
  | { kind: 'template'; id: string }
  | { kind: 'work'; id: string }
  | { kind: 'delete-channel'; id: string }
  /** 看大图，或看图片信息 */
  | { kind: 'image'; picture: Picture; info?: boolean }
  | { kind: 'members' }
  | { kind: 'password' }
  /** 把这张卡存成模板 */
  | { kind: 'save-template'; nodeId: string }
  | { kind: 'edit-template'; id: string }

/** 设置页顶部的三个选项 */
export type SettingsView = ModelKind | 'templates'

export interface Toast {
  id: string
  text: string
  action?: { label: string; run: () => void }
}

/** checking 正在确认登录；signed-out 登录页；failed 读不到服务器；ready 画布 */
export type Phase = 'checking' | 'signed-out' | 'failed' | 'ready'

/** 单独读取失败的部分。这些不影响使用画布，就在各自的位置说明并允许重试 */
export type Part = 'jobs' | 'works' | 'sessions' | 'templates'

/** 「我的作品」抽屉里正看着的那一页 */
export interface Shelf {
  view: WorksView
  q: string
  items: Work[]
  total: number
  /** 下一页的位置，没有更多时为空 */
  next: string
  busy: boolean
  error: string
  /** 选中要一起处理的 */
  picked: string[]
}
export const NO_GPU_INFO: { gpuTimes: GpuTimes; waits: Record<string, Wait>; waking: 'sending' | 'waiting' | null } = { gpuTimes: { readyInSec: null, offInSec: null }, waits: {}, waking: null }
export const EMPTY_SHELF: Shelf = { view: 'all', q: '', items: [], total: 0, next: '', busy: false, error: '', picked: [] }

/** 高级节点编辑器：idle 还没打开过；handoff 在取跳转码；loading 编辑器在载入。返回画布后不卸载，再切过去还是原样 */
export interface EditorState {
  open: boolean
  phase: 'idle' | 'handoff' | 'loading' | 'ready' | 'failed'
  error: string
  /** 编辑器自己报的进度：在下载程序、读节点清单，还是在画节点图 */
  step: '' | 'code' | 'nodes' | 'graph'
  /** 在编辑器里画好、还没拿到画布上的图 */
  images: string[]
  /** 第几次打开，重新打开时换一个新的框架 */
  run: number
}
export const EDITOR_CLOSED: EditorState = { open: false, phase: 'idle', error: '', step: '', images: [], run: 0 }

export interface StudioState {
  phase: Phase
  /** 登录页或失败页上要说明的原因 */
  notice: string | null
  user: User | null
  userId: UserId
  theme: Theme
  /** 按用户 ID 存放。登录过期后重新登录同一个账号，没保存的改动还在 */
  spaces: Record<UserId, Space>
  chats: Record<UserId, ChatBook>
  drafts: Record<UserId, ChatDraft>
  problems: Partial<Record<Part, string>>
  /** 自动保存失败的原因 */
  saveError: string | null
  /** null 表示还没读到 */
  gpu: GpuState | null
  /** 收到显卡状态的时间，倒计时从这里往下减 */
  gpuAt: number
  gpuError: string | null
  gpuTimes: GpuTimes
  /** 每个没画完的任务还要等多久，键是任务编号 */
  waits: Record<string, Wait>
  /** 点了「提前开机」：sending 正在发，waiting 等它开好 */
  waking: 'sending' | 'waiting' | null
  notify: NotifyState
  jobs: Job[]
  /** 正在提交的生图卡，以及提交失败的原因 */
  submits: Record<string, { busy: boolean; error: string }>
  selectedId: string | null
  /** 框选了两张以上时，选中的全部卡片；这时 selectedId 为空 */
  selectedIds: string[]
  /** 最近一次选中的生图卡：AI 建议会填到这里 */
  targetGenId: string | null
  /** 正在拉线的起点 */
  linkFrom: string | null
  leftOpen: boolean
  rightOpen: boolean
  rightTab: 'chat' | 'jobs' | 'settings'
  settingsView: SettingsView
  worksOpen: boolean
  shelf: Shelf
  /** 我的模板和模板收藏，null 表示还没读到 */
  library: MyLibrary | null
  dialog: DialogState | null
  editor: EditorState
  toasts: Toast[]
}

const USER_KEY = 'canvas_user'
export const themeKey = (id: UserId) => `canvas_theme:${id}`
const prefsKey = (id: UserId) => `canvas_prefs:${id}`

export const loadTheme = (id: UserId): Theme => (localStorage.getItem(themeKey(id)) === 'dark' ? 'dark' : 'light')
/** 首帧恢复主题要用到上次登录的是谁 */
export const rememberUser = (id: UserId) => localStorage.setItem(USER_KEY, id)

/** 只和这台电脑有关的偏好：上次开着哪张画布、哪个会话，用哪个模型。内容本身都在服务器上 */
export interface Prefs {
  canvasId: string
  sessionId: string
  chatModelKey: string
  polishModelKey: string
  reasoningEffort: ReasoningEffort
}
export function loadPrefs(id: UserId): Partial<Prefs> {
  try {
    return (JSON.parse(localStorage.getItem(prefsKey(id)) ?? '{}') as Partial<Prefs> | null) ?? {}
  } catch {
    return {}
  }
}

export const blankSession = (): ChatSession => ({ id: `local-${uid()}`, title: '新会话', messages: [], updatedAt: Date.now(), local: true })
export const blankCanvas = (name: string): CanvasDoc => ({ id: uid(), name, nodes: [], edges: [], view: null })
export const firstGen = (space: Space) => space.canvases.find((c) => c.id === space.activeId)?.nodes.find((n) => n.type === 'gen')?.id ?? null

const wide = window.innerWidth >= 1080
const lastUser = localStorage.getItem(USER_KEY) ?? ''

export const useStudio = create<StudioState>()(() => ({
  phase: 'checking',
  notice: null,
  user: null,
  userId: '',
  theme: loadTheme(lastUser),
  spaces: {},
  chats: {},
  drafts: {},
  problems: {},
  saveError: null,
  gpu: null,
  gpuAt: 0,
  gpuError: null,
  ...NO_GPU_INFO,
  notify: notifyState(),
  jobs: [],
  submits: {},
  selectedId: null,
  selectedIds: [],
  targetGenId: null,
  linkFrom: null,
  leftOpen: wide,
  rightOpen: wide,
  rightTab: 'chat',
  settingsView: 'chat',
  worksOpen: false,
  shelf: EMPTY_SHELF,
  library: null,
  dialog: null,
  editor: EDITOR_CLOSED,
  toasts: [],
}))

// ---- 选择器：只在 phase 为 ready 时使用 ----
export const activeCanvas = (s: StudioState): CanvasDoc => {
  const space = s.spaces[s.userId]
  return space.canvases.find((c) => c.id === space.activeId) ?? space.canvases[0]
}
export const activeSession = (s: StudioState): ChatSession => {
  const { sessions, activeId } = s.chats[s.userId]
  return sessions.find((c) => c.id === activeId) ?? sessions[0]
}
export const isAdmin = (s: StudioState) => s.user?.role === 'admin'

/** 服务器可能给新画布、新会话换一个 ID。手里还拿着旧 ID 的操作从这里找到新的 */
export const aliases = new Map<string, string>()
export const realId = (id: string) => aliases.get(id) ?? id

useStudio.subscribe((s, prev) => {
  if (s.phase !== 'ready' || (s.spaces === prev.spaces && s.chats === prev.chats)) return
  const space = s.spaces[s.userId]
  const old = prev.spaces[s.userId]
  const sessionId = s.chats[s.userId].activeId
  if (old && old.activeId === space.activeId && old.chatModelKey === space.chatModelKey && old.polishModelKey === space.polishModelKey && old.reasoningEffort === space.reasoningEffort && prev.chats[s.userId]?.activeId === sessionId) return
  try {
    localStorage.setItem(prefsKey(s.userId), JSON.stringify({ canvasId: space.activeId, sessionId, chatModelKey: space.chatModelKey, polishModelKey: space.polishModelKey, reasoningEffort: space.reasoningEffort } satisfies Prefs))
  } catch {
    // 记不住偏好不影响使用
  }
})
