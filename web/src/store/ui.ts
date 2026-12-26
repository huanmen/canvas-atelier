/** 界面类操作：主题、弹窗、提示、接口设置 */
import * as api from '../lib/api'
import { uid } from '../lib/format'
import { downloadImage, type SaveAs } from '../lib/files'
import { reasonOf } from '../lib/http'
import type { ModelOption } from '../lib/models'
import type { ApiChannel, ChannelDraft, ReasoningEffort, UserId } from '../types'
import { themeKey, useStudio, type ChatDraft, type DialogState, type SettingsView, type Space, type Toast } from './studio'

const set = useStudio.setState
const get = useStudio.getState

/** 同时最多排几条，再多就让最早的先走 */
const MAX_TOASTS = 5
const timers = new Map<string, ReturnType<typeof setTimeout>>()

/** 新提示排在最下面。同一句话还在屏幕上时不再排一条，只重新计时 */
export function toast(text: string, action?: Toast['action']) {
  const same = action ? undefined : get().toasts.find((t) => t.text === text && !t.action)
  const id = same?.id ?? uid()
  const next = { id, text, action }
  set((s) => ({ toasts: same ? s.toasts.map((t) => (t.id === id ? next : t)) : [...s.toasts.slice(1 - MAX_TOASTS), next] }))
  clearTimeout(timers.get(id))
  timers.set(id, setTimeout(() => {
    timers.delete(id)
    dismissToast(id)
  }, action ? 6500 : 3400))
}
export const dismissToast = (id: string) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))

export function toggleTheme() {
  const { theme, userId } = get()
  const next = theme === 'dark' ? 'light' : 'dark'
  localStorage.setItem(themeKey(userId), next)
  set({ theme: next })
}

export const openDialog = (dialog: DialogState) => set({ dialog })
export const closeDialog = () => set({ dialog: null })

export async function saveImage(url: string, name: string, format: SaveAs = 'png') {
  // 原图有好几兆，网慢时要等一会儿，先说一声
  const slow = setTimeout(() => toast('正在取原图，取到就会开始下载'), 1200)
  try {
    await downloadImage(url, name, format)
  } catch (err) {
    toast(`没有下载成功：${reasonOf(err)}`)
  } finally {
    clearTimeout(slow)
  }
}

/** 请求回来时账号可能已经换了，找不到就不改 */
export const patchSpace = (userId: UserId, fn: (space: Space) => Partial<Space>) =>
  set((s) => (s.spaces[userId] ? { spaces: { ...s.spaces, [userId]: { ...s.spaces[userId], ...fn(s.spaces[userId]) } } } : s))

// ---- 接口设置 ----
const setChannels = (userId: UserId, channels: ApiChannel[]) => patchSpace(userId, () => ({ channels }))
/** 点了勾选、还没轮到保存的，重读列表后要补回界面上 */
let waiting: (() => void)[] = []
const reloadChannels = async (userId: UserId) => {
  setChannels(userId, await api.channels())
  waiting.forEach((again) => again())
}

/** 改接口都按先后逐个保存，后做的不会被先做的覆盖 */
let saving: Promise<void> = Promise.resolve()
let unsaved = false
/** 公益生图改了勾选，服务器汇总的那份要重新读 */
let stale = false
function inTurn(userId: UserId, job: () => Promise<void>): Promise<void> {
  const run = saving.then(job)
  const next: Promise<void> = run.catch(() => {}).then(async () => {
    // 后面还有没保存的改动时先不换回，由最后一次处理
    if ((!unsaved && !stale) || saving !== next) return
    unsaved = stale = false
    await reloadChannels(userId).catch(() => {})
  })
  saving = next
  return run
}

/** 勾选模型：界面立刻变，随后保存；没存上就换回服务器上的样子。同名公益模型在几个接口里一起改 */
export function toggleModel({ enabled, members }: Pick<ModelOption, 'enabled'> & { members: Pick<ModelOption['members'][number], 'channelId' | 'model'>[] }) {
  const { userId } = get()
  const on = !enabled
  const hit = (channelId: string, modelId: string) => members.some((m) => m.channelId === channelId && m.model.id === modelId && m.model.enabled !== on)
  const touched = new Set(members.filter((m) => m.model.enabled !== on).map((m) => m.channelId))
  const apply = () => patchSpace(userId, ({ channels }) => ({ channels: channels.map((c) => (touched.has(c.id) ? { ...c, models: c.models.map((m) => (hit(c.id, m.id) ? { ...m, enabled: on } : m)) } : c)) }))
  apply()
  waiting.push(apply)
  void inTurn(userId, async () => {
    waiting = waiting.filter((x) => x !== apply)
    try {
      // 排队时接口可能刚改过名字、地址或已经删掉，以现在的为准
      for (const channel of get().spaces[userId]?.channels.filter((c) => touched.has(c.id)) ?? []) {
        await api.saveChannel(channel)
        stale ||= !!channel.raw
      }
    } catch (err) {
      unsaved = true
      toast(`勾选没有保存：${reasonOf(err)}`)
    }
  })
}

/** 新建或修改接口。失败时抛出原因，由表单显示 */
export async function saveChannel(draft: ChannelDraft, isNew: boolean) {
  const { userId } = get()
  const channel = { ...draft, name: draft.name.trim() || (draft.scope === 'public' ? '公益接口' : '我的接口') }
  await inTurn(userId, async () => {
    await (isNew ? api.createChannel(channel) : api.saveChannel(channel))
    // 编号和密钥状态以服务器为准。已经存上了，刷新列表失败不能算保存失败，否则再点一次会存成两份
    await reloadChannels(userId).catch(() => toast('接口已保存，但列表没有刷新出来，请刷新页面'))
  })
}

export async function deleteChannel(id: string) {
  const { userId } = get()
  await inTurn(userId, async () => {
    await api.deleteChannel(id)
    const shared = get().spaces[userId]?.channels.find((c) => c.id === id)?.raw
    patchSpace(userId, ({ channels }) => ({ channels: channels.filter((c) => c.id !== id) }))
    if (shared) await reloadChannels(userId).catch(() => {})
  })
}

export function toggleTemplate(id: string) {
  const { userId, problems } = get()
  // 没读到已有的勾选时不能改，否则保存会把服务器上的清空
  if (problems.templates) return toast(`还没读到已勾选的模板：${problems.templates}`)
  patchSpace(userId, ({ templateIds }) => ({ templateIds: templateIds.includes(id) ? templateIds.filter((x) => x !== id) : [...templateIds, id] }))
}

// ---- 对话 ----
/** 更新未发送的对话内容；文字里已经删掉的引用一并清掉 */
export function patchDraft(fn: (d: ChatDraft) => Partial<ChatDraft>, userId: UserId = get().userId) {
  set((s) => {
    if (!s.drafts[userId]) return s
    const d = { ...s.drafts[userId], ...fn(s.drafts[userId]) }
    return { drafts: { ...s.drafts, [userId]: { ...d, mentions: d.mentions.filter((m) => d.text.includes(`@${m.label}`)) } } }
  })
}

export const saveChatPrefs = (patch: { chatModelKey?: string; polishModelKey?: string; reasoningEffort?: ReasoningEffort }) => patchSpace(get().userId, () => patch)

export function openSettings(to?: SettingsView) {
  set({ rightOpen: true, rightTab: 'settings', dialog: null, ...(to ? { settingsView: to } : {}) })
}
