/** 对话的会话：切换、新建、读取内容。保存由 sync 负责 */
import * as api from '../lib/api'
import { reasonOf } from '../lib/http'
import type { ChatSession } from '../types'
import { activeSession, blankSession, useStudio } from './studio'
import { setSessionBaseline } from './sync'
import { toast } from './ui'

const set = useStudio.setState
const get = useStudio.getState

/** 列表里只有名字，点开时才读内容 */
export async function loadSession(id: string) {
  const { userId } = get()
  const find = () => get().chats[userId]?.sessions.find((c) => c.id === id)
  const replace = (next: ChatSession) =>
    set((s) => ({ chats: { ...s.chats, [userId]: { ...s.chats[userId], sessions: s.chats[userId].sessions.map((c) => (c.id === id ? next : c)) } } }))
  const session = find()
  if (!session?.load || session.load === 'loading') return
  replace({ ...session, load: 'loading', loadError: undefined })
  try {
    const messages = await api.sessionMessages(id)
    const now = find()
    if (now?.load !== 'loading') return
    const loaded: ChatSession = { ...now, messages, load: undefined }
    setSessionBaseline(loaded)
    replace(loaded)
  } catch (err) {
    const now = find()
    if (now?.load === 'loading') replace({ ...now, load: 'failed', loadError: reasonOf(err) })
  }
}

export function openSession(id: string) {
  set((s) => ({ chats: { ...s.chats, [s.userId]: { ...s.chats[s.userId], activeId: id } } }))
  void loadSession(id)
}

/** 已经有一个空会话时直接用它，免得历史里堆一串空的 */
export function newSession() {
  const s = get()
  const current = activeSession(s)
  if (!current.load && !current.messages.length) return toast('现在就是一个新会话，直接写就行')
  const { sessions } = s.chats[s.userId]
  const empty = sessions.find((c) => c.local && !c.messages.length)
  if (empty) return openSession(empty.id)
  const session = blankSession()
  set({ chats: { ...s.chats, [s.userId]: { sessions: [session, ...sessions], activeId: session.id } } })
}
