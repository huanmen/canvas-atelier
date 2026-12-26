/**
 * 自动保存：把画布、会话、模板勾选的改动存到服务器。
 * 做法是记住服务器已有的那一版，和当前状态比对，不一样的才发。请求逐个发出，后改的不会被先改的覆盖。
 */
import * as api from '../lib/api'
import { ApiError, reasonOf } from '../lib/http'
import type { CanvasDoc, ChatSession } from '../types'
import { aliases, realId, useStudio } from './studio'
import { toast } from './ui'

const set = useStudio.setState
const get = useStudio.getState

const DELAY = 800
const canvases = new Map<string, CanvasDoc>()
const sessions = new Map<string, ChatSession>()
let templates: string[] = []

/** 刚从服务器读到的内容，作为比对的起点。要在写入状态之前调用 */
export function setBaseline(docs: CanvasDoc[], ids: string[]) {
  canvases.clear()
  sessions.clear()
  aliases.clear()
  for (const doc of docs) canvases.set(doc.id, doc)
  templates = ids
}
/** 从服务器读到了一个会话的内容 */
export const setSessionBaseline = (c: ChatSession) => void sessions.set(c.id, c)
export const setTemplateBaseline = (ids: string[]) => (templates = ids)

/** 读回来但没动过的会话不用再存回去 */
const untouched = (c: ChatSession) => c.load || (c.local && !c.messages.length) || sessions.get(c.id) === c

function pending() {
  const s = get()
  const space = s.spaces[s.userId]
  if (s.phase !== 'ready' || !space) return null
  return {
    removed: [...canvases.keys()].filter((id) => !space.canvases.some((c) => c.id === id)),
    docs: space.canvases.filter((c) => canvases.get(c.id) !== c),
    chats: s.chats[s.userId].sessions.filter((c) => !untouched(c)),
    templates: !s.problems.templates && space.templateIds !== templates ? space.templateIds : null,
  }
}
const isDirty = () => {
  const p = pending()
  return !!p && (p.removed.length > 0 || p.docs.length > 0 || p.chats.length > 0 || p.templates !== null)
}

/** 服务器上已经没有了 */
const gone = (err: unknown) => err instanceof ApiError && err.status === 404
/** 网断了一下，过会儿再试就好，和服务器拒绝不是一回事 */
const flaky = (err: unknown) => err instanceof ApiError && (err.status === 0 || err.status >= 502)

async function pushCanvas(id: string) {
  const { userId } = get()
  const doc = get().spaces[userId]?.canvases.find((c) => c.id === id)
  if (!doc) return
  if (canvases.has(id)) {
    if (canvases.get(id) === doc) return
    await api.saveCanvas(doc)
    canvases.set(id, doc)
    return
  }
  const real = await api.createCanvas(doc)
  if (real === id) return void canvases.set(id, doc)
  const saved = { ...doc, id: real }
  aliases.set(id, real)
  canvases.set(real, saved)
  set((s) => {
    const space = s.spaces[userId]
    if (!space) return s
    return { spaces: { ...s.spaces, [userId]: { ...space, activeId: space.activeId === id ? real : space.activeId, canvases: space.canvases.map((c) => (c === doc ? saved : c.id === id ? { ...c, id: real } : c)) } } }
  })
}

async function pushSession(id: string) {
  const { userId } = get()
  const find = (x: string) => get().chats[userId]?.sessions.find((c) => c.id === x)
  let session = find(id)
  if (!session) return
  if (session.local) {
    const real = await api.createSession(session.title)
    aliases.set(id, real)
    set((s) => {
      const book = s.chats[userId]
      if (!book) return s
      return { chats: { ...s.chats, [userId]: { activeId: book.activeId === id ? real : book.activeId, sessions: book.sessions.map((c) => (c.id === id ? { ...c, id: real, local: undefined } : c)) } } }
    })
    session = find(real)
  }
  if (!session || untouched(session)) return
  try {
    await api.saveSession(session)
  } catch (err) {
    if (!gone(err)) throw err
    // 在别处删掉了，这里还在用：当成新会话重新建
    const { id: old } = session
    set((s) => ({ chats: { ...s.chats, [userId]: { ...s.chats[userId], sessions: s.chats[userId].sessions.map((c) => (c.id === old ? { ...c, local: true } : c)) } } }))
    return pushSession(old)
  }
  sessions.set(session.id, session)
}

let line: Promise<unknown> = Promise.resolve()
/** 所有写操作排成一队 */
function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const next = line.then(work)
  line = next.catch(() => {})
  return next
}

let timer = 0
let failures = 0
function schedule(ms: number) {
  if (!timer) timer = window.setTimeout(() => void flush(), ms)
}

async function pushAll() {
  const p = pending()
  if (!p) return
  let problem: unknown = null
  // 一项失败不耽误其他项
  const attempt = (work: Promise<unknown>) => work.catch((err: unknown) => void (problem ??= err))
  for (const id of p.removed) await attempt(api.deleteCanvas(id).catch((err) => { if (!gone(err)) throw err }).then(() => canvases.delete(id)))
  for (const doc of p.docs) await attempt(pushCanvas(doc.id))
  for (const chat of p.chats) await attempt(pushSession(chat.id))
  if (p.templates) {
    const ids = p.templates
    await attempt(api.saveTemplateIds(ids).then(() => setTemplateBaseline(ids)))
  }
  if (problem) throw problem
}

/** 立刻保存。返回是否全部存好 */
export async function flush(): Promise<boolean> {
  clearTimeout(timer)
  timer = 0
  try {
    await enqueue(pushAll)
    failures = 0
    if (get().saveError) set({ saveError: null })
    if (isDirty()) schedule(DELAY)
    return true
  } catch (err) {
    // 登录过期时停下，重新登录后再继续
    if (get().phase !== 'ready') return false
    // 网络抖一下很常见，先悄悄再试两次，还不行才说
    if (flaky(err) && failures < 2) {
      schedule(failures++ ? 4000 : 1500)
      return false
    }
    const reason = reasonOf(err)
    if (!get().saveError) toast(`改动还没有保存：${reason}`, { label: '重试', run: () => void flush() })
    set({ saveError: reason })
    schedule(Math.min(60_000, 5000 * 2 ** failures++))
    return false
  }
}

useStudio.subscribe((s, prev) => {
  if (s.phase !== 'ready' || (s.phase === prev.phase && s.spaces === prev.spaces && s.chats === prev.chats)) return
  if (!timer && isDirty()) schedule(DELAY)
})

/** 提交生图前，画布必须已经在服务器上。返回它的正式 ID */
export async function ensureCanvas(id: string) {
  await enqueue(async () => {
    if (!canvases.has(realId(id))) await pushCanvas(id)
  })
  return realId(id)
}

/** 发送对话前，会话必须已经在服务器上。返回它的正式 ID */
export async function ensureSession(id: string) {
  await enqueue(async () => {
    const { chats, userId } = get()
    if (chats[userId]?.sessions.find((c) => c.id === realId(id))?.local) await pushSession(id)
  })
  return realId(id)
}

// 关闭页面时把最后的改动发出去；之前就存不上的，先拦一下
window.addEventListener('pagehide', () => {
  const p = pending()
  if (!p) return
  const quiet = (work: Promise<unknown>) => void work.catch(() => {})
  for (const doc of p.docs) if (canvases.has(doc.id)) quiet(api.saveCanvas(doc, true))
  for (const chat of p.chats) if (!chat.local) quiet(api.saveSession(chat, true))
  if (p.templates) quiet(api.saveTemplateIds(p.templates, true))
})
window.addEventListener('beforeunload', (e) => {
  if (get().saveError && isDirty()) e.preventDefault()
})
