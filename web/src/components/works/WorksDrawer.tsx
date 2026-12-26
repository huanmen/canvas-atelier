import { Check, CircleAlert, Download, ImagePlus, LoaderCircle, RotateCcw, Search, Star, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RATIO_SIZE } from '../../art'
import type { WorksView } from '../../lib/api'
import { cx, timeAgo } from '../../lib/format'
import { addRef } from '../../store/canvas'
import { loadMoreWorks, loadShelf, packWorks, pickWork, pickWorks, removeWorks, restoreWorks, setShelfView, starWorks } from '../../store/library'
import { useStudio } from '../../store/studio'
import { openDialog, toast } from '../../store/ui'
import type { Work } from '../../types'
import { Art } from '../ui/Art'
import { SaveMenu } from '../ui/SaveMenu'
import { Segmented } from '../ui/Segmented'

export const WORK_DRAG = 'application/x-canvas-work'

export function placeAsReference(work: Work) {
  addRef({ kind: 'remote', url: work.url })
  toast(`「${work.title}」已作为参考图放进画布`)
}

/** 回收站里还能留多久 */
export function timeLeft(at: number) {
  const hours = Math.ceil((at - Date.now()) / 3600e3)
  return hours <= 1 ? '不到 1 小时后彻底删除' : hours < 24 ? `${hours} 小时后彻底删除` : `${Math.ceil(hours / 24)} 天后彻底删除`
}

const ICON = 'flex size-7 items-center justify-center rounded-md bg-panel/95 text-ink shadow-card hover:text-accent'
const SHY = 'opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100'

function WorkTile({ work, picked, picking }: { work: Work; picked: boolean; picking: boolean }) {
  const gone = work.expiresAt !== null
  return (
    <figure
      draggable={!gone}
      onDragStart={(e) => {
        e.dataTransfer.setData(WORK_DRAG, work.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      data-testid="work"
      className="group relative"
    >
      <button onClick={() => openDialog({ kind: 'work', id: work.id })} aria-label={`预览 ${work.title}`} className={cx('block w-full overflow-hidden rounded-lg', picked ? 'ring-2 ring-accent' : 'ring-1 ring-line')}>
        <Art source={{ kind: 'remote', url: work.url }} thumb alt={work.title} className={cx('w-full object-cover', gone && 'opacity-60')} style={work.ratio ? { aspectRatio: RATIO_SIZE[work.ratio].join('/') } : undefined} />
      </button>
      <button role="checkbox" aria-checked={picked} aria-label={`选中 ${work.title}`} onClick={() => pickWork(work.id)} className={cx('absolute left-1.5 top-1.5 flex size-6 items-center justify-center rounded-md border shadow-card', picked ? 'border-transparent bg-accent text-on-accent' : 'border-line bg-panel/95 text-transparent hover:text-ink-3', !picked && !picking && SHY)}>
        <Check size={14} strokeWidth={3} />
      </button>
      <div className={cx('absolute right-1.5 top-1.5 flex gap-1', SHY)}>
        {gone ? (
          <button onClick={() => void restoreWorks([work.id])} aria-label={`恢复${work.title}`} title="恢复" className={ICON}><RotateCcw size={14} /></button>
        ) : (
          <>
            <button onClick={() => placeAsReference(work)} aria-label={`把${work.title}放入画布`} title="放入画布作参考图" className={ICON}><ImagePlus size={14} /></button>
            <SaveMenu align="right" url={work.url} name={work.title} label={`下载${work.title}`} className={ICON}>{null}</SaveMenu>
          </>
        )}
      </div>
      <figcaption className="mt-1.5 flex items-start gap-1">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{work.title}</span>
          <span className={cx('block truncate text-xs', gone ? 'text-danger' : 'text-ink-3')}>{gone ? timeLeft(work.expiresAt!) : [work.look, timeAgo(work.createdAt)].filter(Boolean).join('，')}</span>
        </span>
        {!gone && (
          <button onClick={() => void starWorks([work.id], !work.starred)} aria-pressed={work.starred} aria-label={`${work.starred ? '取消收藏' : '收藏'}${work.title}`} title={work.starred ? '取消收藏' : '收藏'} className={cx('-mr-1 flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-hover', work.starred ? 'text-wake' : 'text-ink-3 hover:text-ink')}>
            <Star size={15} fill={work.starred ? 'currentColor' : 'none'} />
          </button>
        )}
      </figcaption>
    </figure>
  )
}

/** 按高度把图分到两列。只往后加，读出下一页时前面的不会换位置 */
function columns(items: Work[]) {
  const cols: Work[][] = [[], []]
  const height = [0, 0]
  for (const w of items) {
    const i = height[1] < height[0] ? 1 : 0
    const [a, b] = w.ratio ? RATIO_SIZE[w.ratio] : [1, 1]
    cols[i].push(w)
    height[i] += b / a + 0.3
  }
  return cols
}

function PickBar({ works, trash }: { works: Work[]; trash: boolean }) {
  const [packing, setPacking] = useState<number | null>(null)
  const ids = works.map((w) => w.id)
  const starred = works.every((w) => w.starred)
  const act = (label: string, icon: ReactNode, run: () => void, danger?: boolean) => <button disabled={packing !== null} onClick={run} className={cx('btn-quiet h-8 !px-2 disabled:opacity-50', danger && '!text-danger')}>{icon}{label}</button>
  return (
    <div role="group" aria-label="选中的作品" className="flex flex-wrap items-center gap-0.5 border-t border-line bg-panel px-4 py-2">
      <span className="mr-auto whitespace-nowrap text-xs text-ink-2">{packing === null ? `已选 ${works.length} 幅` : `正在取原图 ${packing}/${works.length}`}</span>
      {trash
        ? act('恢复', <RotateCcw size={14} />, () => void restoreWorks(ids))
        : (
          <>
            {act('打包下载', packing === null ? <Download size={14} /> : <LoaderCircle size={14} className="animate-spin" />, () => {
              setPacking(0)
              void packWorks(works, setPacking).finally(() => setPacking(null))
            })}
            {act(starred ? '取消收藏' : '收藏', <Star size={14} />, () => void starWorks(ids, !starred))}
            {act('删除', <Trash2 size={14} />, () => void removeWorks(ids), true)}
          </>
        )}
      <button disabled={packing !== null} onClick={() => pickWorks([])} aria-label="取消选择" title="取消选择" className="btn-quiet size-8 !px-0 disabled:opacity-50"><X size={15} /></button>
    </div>
  )
}

const VIEWS: { value: WorksView; label: string }[] = [{ value: 'all', label: '全部' }, { value: 'starred', label: '收藏' }, { value: 'trash', label: '回收站' }]

/** 非模态抽屉：打开时仍能操作画布，方便把作品直接拖出来 */
export function WorksDrawer() {
  const { view, q, items, total, next, busy, error, picked } = useStudio((s) => s.shelf)
  const [text, setText] = useState(q)
  const typed = useRef(false)
  const close = () => useStudio.setState({ worksOpen: false })

  useEffect(() => void loadShelf(), [])
  // 停一下再搜，不用每个字都去问服务器
  useEffect(() => {
    if (!typed.current) return
    const id = setTimeout(() => void loadShelf({ q: text }), 250)
    return () => clearTimeout(id)
  }, [text])

  const cols = useMemo(() => columns(items), [items])
  const chosen = items.filter((w) => picked.includes(w.id))
  const searching = q.trim() !== ''
  const search = (v: string) => {
    typed.current = true
    setText(v)
  }
  const empty = searching ? `没有找到「${q.trim()}」` : view === 'trash' ? '回收站是空的。' : view === 'starred' ? '还没有收藏。点作品右下角的星星就会收进这里。' : '还没有作品。画完的图会自动收进这里。'

  return (
    <aside aria-label="我的作品" onKeyDown={(e) => e.key === 'Escape' && close()} className="anim-slide absolute inset-y-0 right-0 z-30 flex w-[420px] max-w-full flex-col border-l border-line bg-panel shadow-float">
      <header className="flex items-start justify-between px-5 pb-3 pt-4">
        <div>
          <h2 className="font-title text-xl leading-tight">我的作品</h2>
          <p className="mt-0.5 text-xs text-ink-3">{view === 'trash' ? '删除的作品留 3 天，到期彻底删除' : total ? `${searching ? '找到' : '共'} ${total} 幅，只有你能看到。拖到画布上可以当参考图` : '只有你能看到'}</p>
        </div>
        <button onClick={close} aria-label="关闭我的作品" className="btn-quiet size-8 !px-0"><X size={17} /></button>
      </header>
      <div className="flex gap-2 px-5 pb-3">
        <Segmented label="作品分类" value={view} onChange={setShelfView} options={VIEWS} className="shrink-0" />
        <label className="relative block min-w-0 flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
          <input value={text} onChange={(e) => search(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && text && (e.stopPropagation(), search(''))} aria-label="搜索作品" placeholder="搜画面描述" className="field h-8 !py-0 !pl-8 !pr-7" />
          {text && <button onClick={() => search('')} aria-label="清空搜索" className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-3 hover:text-ink"><X size={13} /></button>}
        </label>
      </div>
      <div key={view} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {error && (
          <div role="alert" className="mb-3 flex items-start gap-2 rounded-lg bg-sunken px-3 py-2 text-xs text-danger">
            <CircleAlert size={14} className="mt-px shrink-0" />
            <span className="min-w-0 flex-1 break-words">作品没有读到：{error}</span>
            <button onClick={() => void loadShelf()} className="shrink-0 font-semibold text-accent">重试</button>
          </div>
        )}
        {items.length ? (
          <div className="flex items-start gap-3 pt-0.5">
            {cols.map((col, i) => <div key={i} className="min-w-0 flex-1 space-y-4">{col.map((w) => <WorkTile key={w.id} work={w} picked={picked.includes(w.id)} picking={chosen.length > 0} />)}</div>)}
          </div>
        ) : busy ? (
          <p role="status" className="flex items-center gap-2 py-5 text-ink-3"><LoaderCircle size={15} className="animate-spin" />正在读取</p>
        ) : (
          !error && <p className="rounded-lg bg-sunken px-4 py-5 text-ink-2">{empty}</p>
        )}
        {next && items.length > 0 && (
          <button disabled={busy} onClick={() => void loadMoreWorks()} className="btn mt-5 w-full disabled:opacity-60">{busy && <LoaderCircle size={14} className="animate-spin" />}显示更早的作品</button>
        )}
      </div>
      {chosen.length > 0 && <PickBar works={chosen} trash={view === 'trash'} />}
    </aside>
  )
}
