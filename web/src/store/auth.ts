/** 登录、退出，以及登录后把当前账号的内容读进来 */
import { TEMPLATE_MAP } from '../content/templates'
import * as api from '../lib/api'
import { ApiError, reasonOf, setUnauthorizedHandler } from '../lib/http'
import { shrinkMasks } from './canvas'
import { applyResults, startPolling, stopPolling } from './jobs'
import { loadSession } from './sessions'
import { blankCanvas, blankSession, EMPTY_DRAFT, EMPTY_SHELF, firstGen, loadPrefs, loadTheme, NO_GPU_INFO, rememberUser, useStudio, type Part, type Space, type StudioState } from './studio'
import { flush, setBaseline, setTemplateBaseline } from './sync'
import { patchSpace, toast } from './ui'

/** 以前勾选过、现在已经删掉的提示词模板不再算数 */
const known = (id: string) => TEMPLATE_MAP.has(id)
const set = useStudio.setState
const get = useStudio.getState

setUnauthorizedHandler(() => {
  if (get().phase !== 'ready') return
  stopPolling()
  // 内容先留在内存里：重新登录同一个账号后接着保存
  set({ phase: 'signed-out', notice: '登录已过期，请重新登录。没保存的改动还在，登录后会继续保存。', dialog: null })
})

const latest = <T extends { updatedAt: number }>(list: T[]) => [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0]

async function enter() {
  const { user, channels } = await api.me()
  const { userId, spaces } = get()
  rememberUser(user.id)
  if (userId === user.id && spaces[userId]) {
    set({ phase: 'ready', notice: null, user, spaces: { [userId]: { ...spaces[userId], channels } } })
    return startPolling()
  }

  const [docs, jobs, works, sessions, templates] = await Promise.allSettled([api.canvases(), api.jobs(), api.works(), api.sessions(), api.templateIds()])
  // 画布读不到就不进去：在空画布上动手，会让人以为东西丢了
  if (docs.status === 'rejected') throw docs.reason
  const problems: StudioState['problems'] = {}
  const take = <T,>(part: Part, r: PromiseSettledResult<T[]>): T[] => {
    if (r.status === 'fulfilled') return r.value
    problems[part] = reasonOf(r.reason)
    return []
  }

  const prefs = loadPrefs(user.id)
  const canvases = docs.value.length ? docs.value : [blankCanvas('空白画布 1')]
  const space: Space = {
    canvases,
    activeId: canvases.find((c) => c.id === prefs.canvasId)?.id ?? canvases[0].id,
    works: take('works', works),
    channels,
    chatModelKey: prefs.chatModelKey ?? '',
    polishModelKey: prefs.polishModelKey ?? '',
    reasoningEffort: prefs.reasoningEffort ?? 'medium',
    templateIds: take('templates', templates).filter(known),
  }
  const list = take('sessions', sessions)
  // 上次停在一个还没说话的新会话，就还从新会话开始
  const last = prefs.sessionId?.startsWith('local-') ? undefined : (list.find((c) => c.id === prefs.sessionId) ?? latest(list))
  const blank = blankSession()
  const gen = firstGen(space)
  setBaseline(docs.value, space.templateIds)
  set({
    phase: 'ready', notice: null, user, userId: user.id, theme: loadTheme(user.id), problems, saveError: null,
    spaces: { [user.id]: space },
    chats: { [user.id]: { sessions: last ? list : [blank, ...list], activeId: last?.id ?? blank.id } },
    drafts: { [user.id]: EMPTY_DRAFT },
    jobs: take('jobs', jobs), submits: {}, gpu: null, gpuError: null, ...NO_GPU_INFO,
    selectedId: gen, selectedIds: [], targetGenId: gen, linkFrom: null, dialog: null, worksOpen: false, shelf: EMPTY_SHELF, library: null, toasts: [],
  })
  // 关着页面时画完的图，现在补到卡片上
  applyResults()
  void shrinkMasks()
  if (last) void loadSession(last.id)
  startPolling()
}

/** 打开页面时：登录过就直接进画布，没有就到登录页，连不上就说明原因 */
export async function start() {
  set({ phase: 'checking', notice: null })
  try {
    if (await api.hasSession()) await enter()
    else set({ phase: 'signed-out' })
  } catch (err) {
    set(err instanceof ApiError && err.status === 401 ? { phase: 'signed-out', notice: '登录已过期，请重新登录' } : { phase: 'failed', notice: reasonOf(err) })
  }
}

/** 登录失败时抛出原因，由登录页显示 */
export async function signIn(username: string, password: string) {
  await api.login(username, password)
  try {
    await enter()
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) throw new Error('账号密码没问题，但浏览器没有保存登录状态，请检查是否禁用了 Cookie')
    set({ phase: 'failed', notice: reasonOf(err) })
  }
}

export async function signOut(force = false) {
  if (!(await flush()) && !force && get().phase === 'ready')
    return toast('还有改动没保存，先别退出', { label: '仍然退出', run: () => void signOut(true) })
  if (get().phase !== 'ready') return
  try {
    await api.logout()
  } catch (err) {
    // 登录本来就失效了，等于已经退出
    if (!(err instanceof ApiError && err.status === 401)) return toast(`没有退出成功：${reasonOf(err)}`)
  }
  leave(null)
}

/** 改好后服务器会清掉所有登录。失败时抛出原因，由弹窗显示 */
export async function changePassword(current: string, next: string) {
  if (!(await flush())) throw new Error('画布还有改动没保存上，先别改密码')
  await api.changePassword(current, next)
  leave('密码改好了，请用新密码登录')
}

/** 清掉内存里这个账号的一切，回到登录页 */
function leave(notice: string | null) {
  stopPolling()
  set({ phase: 'signed-out', notice, user: null, dialog: null, saveError: null })
  set({ userId: '', spaces: {}, chats: {}, drafts: {}, jobs: [], submits: {}, problems: {}, shelf: EMPTY_SHELF, library: null, toasts: [], gpu: null, gpuError: null, ...NO_GPU_INFO })
}

/** 重新读取刚才没读到的那一部分 */
export async function reload(part: Part) {
  const { userId } = get()
  try {
    if (part === 'jobs') set({ jobs: await api.jobs() })
    else if (part === 'works') {
      const works = await api.works()
      patchSpace(userId, () => ({ works }))
    } else if (part === 'templates') {
      const templateIds = (await api.templateIds()).filter(known)
      setTemplateBaseline(templateIds)
      patchSpace(userId, () => ({ templateIds }))
    } else {
      const found = await api.sessions()
      set((s) => {
        const book = s.chats[userId]
        const known = new Set(book.sessions.map((c) => c.id))
        return { chats: { ...s.chats, [userId]: { ...book, sessions: [...book.sessions, ...found.filter((c) => !known.has(c.id))] } } }
      })
    }
    set((s) => ({ problems: { ...s.problems, [part]: undefined } }))
    if (part === 'jobs' || part === 'works') applyResults()
    if (part === 'jobs') startPolling()
  } catch (err) {
    set((s) => ({ problems: { ...s.problems, [part]: reasonOf(err) } }))
    toast(`还是没读到：${reasonOf(err)}`)
  }
}
