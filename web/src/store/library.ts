/** 作品库（搜索、收藏、回收站、打包下载）和我的模板 */
import * as api from '../lib/api'
import type { WorksView } from '../lib/api'
import { fetchImage, saveBlob } from '../lib/files'
import { reasonOf } from '../lib/http'
import { zip, type ZipFile } from '../lib/zip'
import type { MyTemplate, Work } from '../types'
import { useStudio, type Shelf } from './studio'
import { patchSpace, toast } from './ui'

const set = useStudio.setState
const get = useStudio.getState

// ---- 作品 ----
const patchShelf = (patch: Partial<Shelf>) => set((s) => ({ shelf: { ...s.shelf, ...patch } }))

/** 每读一次加一，只认最后一次的结果 */
let turn = 0
/** 按现在的分类和搜索词从头读 */
export async function loadShelf(change: Partial<Pick<Shelf, 'view' | 'q'>> = {}) {
  const me = ++turn
  const { userId } = get()
  const switched = change.view !== undefined && change.view !== get().shelf.view
  patchShelf({ ...change, busy: true, error: '', picked: switched ? [] : get().shelf.picked, ...(switched && { items: [], total: 0, next: '' }) })
  const { view, q, items } = get().shelf
  // 登录时已经读过最近一页，先摆出来，不让抽屉空着等
  if (view === 'all' && !q.trim() && !items.length) patchShelf({ items: get().spaces[userId]?.works ?? [] })
  try {
    const page = await api.worksPage({ view, q: q.trim() })
    if (me !== turn || get().userId !== userId) return
    const ids = new Set(page.items.map((w) => w.id))
    patchShelf({ ...page, busy: false, picked: get().shelf.picked.filter((id) => ids.has(id)) })
    if (view === 'all' && !q.trim()) patchSpace(userId, () => ({ works: page.items }))
  } catch (err) {
    if (me === turn && get().userId === userId) patchShelf({ busy: false, error: reasonOf(err) })
  }
}

export async function loadMoreWorks() {
  const { shelf, userId } = get()
  if (shelf.busy || !shelf.next) return
  const me = ++turn
  patchShelf({ busy: true, error: '' })
  try {
    const page = await api.worksPage({ view: shelf.view, q: shelf.q.trim(), cursor: shelf.next })
    if (me !== turn || get().userId !== userId) return
    const have = new Set(get().shelf.items.map((w) => w.id))
    patchShelf({ busy: false, next: page.next, items: [...get().shelf.items, ...page.items.filter((w) => !have.has(w.id))] })
  } catch (err) {
    if (me === turn && get().userId === userId) patchShelf({ busy: false, error: reasonOf(err) })
  }
}

export const setShelfView = (view: WorksView) => void loadShelf({ view })

/** 抽屉和画布都可能要找一幅作品 */
export const findWork = (id: string) => {
  const s = get()
  return s.shelf.items.find((w) => w.id === id) ?? s.spaces[s.userId]?.works.find((w) => w.id === id)
}

export const pickWork = (id: string) => set(({ shelf }) => ({ shelf: { ...shelf, picked: shelf.picked.includes(id) ? shelf.picked.filter((x) => x !== id) : [...shelf.picked, id] } }))
export const pickWorks = (picked: string[]) => patchShelf({ picked })

const edit = (ids: string[], fn: (w: Work) => Work | null) => {
  const hit = new Set(ids)
  const apply = (list: Work[]) => list.flatMap((w) => (hit.has(w.id) ? (fn(w) ?? []) : w))
  const { userId } = get()
  patchSpace(userId, ({ works }) => ({ works: apply(works) }))
  set(({ shelf }) => {
    const items = apply(shelf.items)
    return { shelf: { ...shelf, items, total: Math.max(0, shelf.total - (shelf.items.length - items.length)), picked: shelf.picked.filter((id) => items.some((w) => w.id === id)) } }
  })
}

export async function starWorks(ids: string[], starred: boolean) {
  edit(ids, (w) => ({ ...w, starred }))
  try {
    await api.updateWorks(ids, { starred })
  } catch (err) {
    toast(`收藏没有保存：${reasonOf(err)}`)
    return void loadShelf()
  }
  if (get().shelf.view === 'starred') void loadShelf()
}

const some = (ids: string[], title?: string) => (ids.length === 1 && title ? `「${title}」` : `${ids.length} 幅作品`)

export async function removeWorks(ids: string[]) {
  const name = some(ids, findWork(ids[0])?.title)
  try {
    await api.updateWorks(ids, { deleted: true })
    edit(ids, () => null)
    toast(`${name}已移到回收站，3 天内可以恢复`, { label: '撤销', run: () => void restoreWorks(ids) })
    // 后面还有没读出来的，补上空出来的位置
    if (get().shelf.next) void loadShelf()
  } catch (err) {
    toast(`没有删除成功：${reasonOf(err)}`)
  }
}

export async function restoreWorks(ids: string[]) {
  const name = some(ids, findWork(ids[0])?.title)
  try {
    await api.updateWorks(ids, { deleted: false })
    toast(`${name}已恢复`)
  } catch (err) {
    toast(`没有恢复成功：${reasonOf(err)}`)
  }
  await loadShelf()
  if (get().shelf.view !== 'all') {
    const { userId } = get()
    const works = await api.works().catch(() => null)
    if (works) patchSpace(userId, () => ({ works }))
  }
}

/** 逐张取原图，在浏览器里打成一个 zip。progress 报告取到第几张 */
export async function packWorks(works: Work[], progress: (done: number) => void) {
  const files: (ZipFile | null)[] = works.map(() => null)
  let next = 0
  let done = 0
  // 原图在网关，一次取三张
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < works.length) {
      const i = next++
      const w = works[i]
      const blob = await fetchImage(w.url).catch(() => null)
      if (blob) files[i] = { name: `${String(i + 1).padStart(2, '0')} ${w.title.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ').trim() || '未命名'}.${blob.type.split('/')[1].split('+')[0].replace('jpeg', 'jpg')}`, blob, time: w.createdAt }
      progress(++done)
    }
  }))
  const ok = files.filter((f) => f !== null)
  if (!ok.length) return toast('图片一张都没取到，请检查网络后再试')
  const day = new Date()
  saveBlob(await zip(ok), `画布工坊作品 ${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}.zip`)
  toast(ok.length < works.length ? `打包好了 ${ok.length} 幅，另外 ${works.length - ok.length} 幅没有取到，请稍后再试` : `已打包 ${ok.length} 幅作品`)
}

// ---- 我的模板 ----
/** 失败时抛出原因，由调用的地方显示 */
const keep = async (work: Promise<api.MyLibrary>) => {
  const { userId } = get()
  const library = await work
  if (get().userId === userId) set({ library })
}
export const loadLibrary = () => keep(api.myLibrary())
export const saveMyTemplate = (body: { name: string; shared: boolean; image: string; card: MyTemplate['card'] }) => keep(api.saveMyTemplate(body))
export const updateMyTemplate = (id: string, body: { name?: string; shared?: boolean }) => keep(api.updateMyTemplate(id, body))
export const deleteMyTemplate = (id: string) => keep(api.deleteMyTemplate(id))

export async function starTemplate(id: string, on: boolean) {
  set((s) => (s.library ? { library: { ...s.library, stars: on ? [id, ...s.library.stars] : s.library.stars.filter((x) => x !== id) } } : s))
  try {
    await keep(api.starTemplate(id, on))
  } catch (err) {
    toast(`收藏没有保存：${reasonOf(err)}`)
    await loadLibrary().catch(() => {})
  }
}
