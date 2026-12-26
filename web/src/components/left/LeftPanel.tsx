import { PanelLeftClose, PanelLeftOpen, Pencil, Search, Star, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { galleryPreview, LIBRARY, loadGallery, type GalleryItem, type LibraryTemplate } from '../../content/library'
import { STYLE_MAP } from '../../content/styles'
import { EDIT_STYLE, sharedModelOf } from '../../content/sharedModels'
import { FLOW_KINDS, flowPreview, WORKFLOWS, type Workflow } from '../../content/workflows'
import { cx } from '../../lib/format'
import { reasonOf } from '../../lib/http'
import { addGallery, addMine, addTemplate, addWorkflow } from '../../store/canvas'
import { loadLibrary, starTemplate } from '../../store/library'
import { useStudio } from '../../store/studio'
import { openDialog } from '../../store/ui'
import type { MyTemplate } from '../../types'
import { Art } from '../ui/Art'
import { Segmented } from '../ui/Segmented'

export const TEMPLATE_DRAG = 'application/x-canvas-template'
const MODEL = { krea: 'Krea 2', moss: 'MOSS', qwen: 'Qwen Image 2.1', zimage: 'Z-Image Turbo', anima: 'Anima 动漫' }
const OFFICIAL = '官方模板'
type Scope = 'all' | 'starred' | 'mine'

/** 每个词都要对上，不分大小写 */
const matcher = (query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return (...text: string[]) => {
    const all = text.join(' ').toLowerCase()
    return words.every((w) => all.includes(w))
  }
}

interface TileProps { id: string; name: string; note: string; title: string; testId: string; picture: ReactNode; onPlace: () => void; wide?: boolean; onEdit?: () => void }
function Tile({ id, name, note, title, testId, picture, onPlace, wide, onEdit }: TileProps) {
  const starred = useStudio((s) => s.library?.stars.includes(id))
  const ready = useStudio((s) => s.library !== null)
  const tile = (
    <button
      draggable
      data-testid={testId}
      onDragStart={(e) => {
        e.dataTransfer.setData(TEMPLATE_DRAG, id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={onPlace}
      title={title}
      className={wide ? 'group flex w-full items-start gap-3 text-left' : 'block w-full min-w-0 text-left'}
    >
      <span className={`block shrink-0 overflow-hidden rounded-lg bg-sunken ring-1 ring-line transition-shadow group-hover:ring-2 group-hover:ring-accent ${wide ? 'w-[72px]' : ''}`}>{picture}</span>
      <span className="block min-w-0">
        <span className={`block text-[13px] font-medium leading-snug ${wide ? '' : 'mt-1.5'}`}>{name}</span>
        <span className={`block text-xs text-ink-3 ${wide ? 'mt-0.5' : 'truncate'}`}>{note}</span>
      </span>
    </button>
  )
  if (wide) return tile
  const shy = 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100'
  const icon = 'absolute top-1 flex size-7 items-center justify-center rounded-md bg-panel/95 shadow-card transition-opacity'
  return (
    <div className="group relative min-w-0 self-start">
      {tile}
      {ready && (
        <button onClick={() => void starTemplate(id, !starred)} aria-pressed={starred} aria-label={`${starred ? '取消收藏' : '收藏'}模板 ${name}`} title={starred ? '取消收藏' : '收藏'} className={cx(icon, 'right-1', starred ? 'text-wake' : `text-ink-2 hover:text-ink ${shy}`)}>
          <Star size={14} fill={starred ? 'currentColor' : 'none'} />
        </button>
      )}
      {onEdit && <button onClick={onEdit} aria-label={`修改模板 ${name}`} title="改名或删除" className={cx(icon, 'left-1 text-ink-2 hover:text-ink', shy)}><Pencil size={13} /></button>}
    </div>
  )
}

const NEEDS = <span className="absolute bottom-1 left-1 rounded bg-raised px-1.5 py-px text-[11px] text-ink-2">需要图片</span>
const OfficialTile = ({ t }: { t: LibraryTemplate }) => (
  <Tile
    id={t.id} testId="library-template" name={t.name} note={OFFICIAL} title={`${t.purpose}点击放到画布，也可以拖到想放的位置`} onPlace={() => addTemplate(t)}
    picture={<Art source={{ kind: 'remote', url: t.preview }} alt={`${t.name}的效果图`} className="aspect-square w-full object-cover" />}
  />
)
const GalleryTile = ({ t }: { t: GalleryItem }) => (
  <Tile
    id={t.id} testId="library-template" name={t.name} note={t.by} title={`${t.about}…\n来源：${t.by}。${t.ref ? '要先放一张图。' : ''}点击放到画布，也可以拖到想放的位置`} onPlace={() => void addGallery(t)}
    picture={
      <span className="relative block">
        <img src={galleryPreview(t.id)} alt={`${t.name}的效果图`} loading="lazy" decoding="async" draggable={false} className="aspect-square w-full object-cover" />
        {t.ref && NEEDS}
      </span>
    }
  />
)
const mineNote = (t: MyTemplate) => (t.mine ? (t.shared ? '所有人可用' : '我的模板') : '管理员提供')
const MineTile = ({ t }: { t: MyTemplate }) => (
  <Tile
    id={t.id} testId="library-template" name={t.name} note={mineNote(t)} title={`${t.card.prompt.slice(0, 80)}\n${t.card.needsRef ? '要先放一张图。' : ''}点击放到画布，也可以拖到想放的位置`} onPlace={() => addMine(t)} onEdit={t.mine ? () => openDialog({ kind: 'edit-template', id: t.id }) : undefined}
    picture={
      <span className="relative block">
        <img src={t.preview} alt={`${t.name}的效果图`} loading="lazy" decoding="async" draggable={false} className="aspect-square w-full object-cover" />
        {t.card.needsRef && NEEDS}
      </span>
    }
  />
)
const FlowTile = ({ w }: { w: Workflow }) => (
  <Tile
    wide id={w.id} testId="workflow" name={w.name} note={w.hint} title={`${w.source}。点击放到画布，也可以拖到想放的位置`} onPlace={() => addWorkflow(w)}
    picture={<Art source={{ kind: 'remote', url: flowPreview(w.id) }} alt="" className="aspect-square w-full object-cover" />}
  />
)

export function LeftPanel() {
  const open = useStudio((s) => s.leftOpen)
  const setOpen = (leftOpen: boolean) => useStudio.setState({ leftOpen })
  const [tab, setTab] = useState<'templates' | 'flows'>('templates')
  const [query, setQuery] = useState('')
  const [cat, setCat] = useState('')
  const [gallery, setGallery] = useState<{ cats: string[]; items: GalleryItem[] } | null>(null)
  const [error, setError] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const library = useStudio((s) => s.library)
  const [mineError, setMineError] = useState('')

  const load = () => {
    setError('')
    loadGallery().then(setGallery, (err) => setError(reasonOf(err)))
  }
  useEffect(() => {
    if (open && !gallery) load()
  }, [open, gallery])
  const loadMine = () => {
    setMineError('')
    loadLibrary().catch((err) => setMineError(reasonOf(err)))
  }
  useEffect(() => {
    if (open && !useStudio.getState().library) loadMine()
  }, [open])

  const found = useMemo(() => {
    const hit = matcher(query)
    return {
      mine: (library?.templates ?? []).filter((t) => hit(t.name, t.card.prompt, mineNote(t), '我的模板')),
      official: LIBRARY.filter((t) => hit(t.name, t.purpose, t.zh, OFFICIAL)),
      items: (gallery?.items ?? []).filter((t) => hit(t.name, t.cat, t.about, t.by, t.ref ? sharedModelOf(EDIT_STYLE).name : MODEL[t.model], t.ref ? '改图 参考图' : '文生图')),
      flows: WORKFLOWS.filter((w) => hit(w.name, w.kind, w.hint, w.source, STYLE_MAP[w.cover].name)),
    }
  }, [query, gallery, library])

  if (!open)
    return (
      <button onClick={() => setOpen(true)} aria-label="展开左侧面板" title="展开" className="absolute left-3 top-3 z-20 flex size-9 items-center justify-center rounded-lg border border-line bg-panel text-ink-2 shadow-card hover:text-ink">
        <PanelLeftOpen size={16} />
      </button>
    )

  const searching = query.trim() !== ''
  const stars = new Set(library?.stars)
  const wanted = (id: string, group: string) => (scope === 'starred' ? stars.has(id) : scope === 'mine' ? group === 'mine' : !cat || group === cat)
  const mine = found.mine.filter((t) => wanted(t.id, 'mine') && (scope !== 'mine' || t.mine))
  const official = found.official.filter((t) => wanted(t.id, OFFICIAL))
  const items = found.items.filter((t) => wanted(t.id, t.cat))
  const flowTab = tab === 'flows'
  const shown = mine.length + official.length + items.length
  const none = flowTab ? !found.flows.length : !shown
  const templates = found.mine.length + found.official.length + found.items.length
  const elsewhere = flowTab ? templates : found.flows.length
  /** 这个范围里本来就没有东西，不是没搜到 */
  const blank = !flowTab && !searching && (scope === 'starred' ? '还没有收藏。鼠标移到模板上，点右上角的星星。' : scope === 'mine' ? '还没有存过。画好一张图后，点卡片上的「存为模板」。' : '')
  const size = (n: number) => (searching ? ` ${n}` : '')

  return (
    <aside aria-label="模板和工作流" className="absolute inset-y-0 left-0 z-20 flex w-[264px] flex-col border-r border-line bg-panel max-[1079px]:shadow-float">
      <div className="flex items-center gap-2 py-2.5 pl-3 pr-2">
        <Segmented
          label="左侧内容"
          className="flex-1"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'templates', label: `模板${size(templates)}`, title: '写好描述的现成画面，放好就能画' },
            { value: 'flows', label: `工作流${size(found.flows.length)}`, title: '处理步骤，内容由你来写' },
          ]}
        />
        <button onClick={() => setOpen(false)} aria-label="收起左侧面板" title="收起" className="btn-quiet size-8 !px-0">
          <PanelLeftClose size={17} />
        </button>
      </div>
      <div className="space-y-2 px-3 pb-3">
        <label className="relative block">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} aria-label="搜索模板和工作流" placeholder="搜名称、用途或模型" className="field !pl-8 !pr-8" />
          {query && (
            <button onClick={() => setQuery('')} aria-label="清空搜索" className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-3 hover:text-ink">
              <X size={13} />
            </button>
          )}
        </label>
        {!flowTab && (
          <Segmented<Scope> label="模板范围" value={scope} onChange={setScope} options={[{ value: 'all', label: '全部' }, { value: 'starred', label: '收藏' }, { value: 'mine', label: '我的模板' }]} />
        )}
        {!flowTab && gallery && scope === 'all' && (
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="模板分类" className="field">
            <option value="">全部分类</option>
            <option value={OFFICIAL}>{OFFICIAL}</option>
            {gallery.cats.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
      </div>

      {/* 换页、换分类后从头看起 */}
      <div key={`${tab} ${cat} ${scope}`} className="min-h-0 flex-1 overflow-y-auto px-3 pb-5 pt-0.5">
        {flowTab ? (
          FLOW_KINDS.map((kind) => {
            const list = found.flows.filter((w) => w.kind === kind)
            return (
              list.length > 0 && (
                <section key={kind} aria-label={kind} className="mb-5">
                  <h3 className="mb-2 text-xs font-semibold text-ink-2">{kind}</h3>
                  <div className="space-y-3">{list.map((w) => <FlowTile key={w.id} w={w} />)}</div>
                </section>
              )
            )
          })
        ) : (
          <div className="grid grid-cols-2 gap-x-2.5 gap-y-4">
            {mine.map((t) => <MineTile key={t.id} t={t} />)}
            {official.map((t) => <OfficialTile key={t.id} t={t} />)}
            {items.map((t) => <GalleryTile key={t.id} t={t} />)}
          </div>
        )}
        {!flowTab && mineError && (
          <div role="alert" className="mt-4 text-xs text-ink-2">
            <p>收藏和我的模板没有读到：{mineError}</p>
            <button onClick={loadMine} className="btn mt-2 h-8">重新读取</button>
          </div>
        )}
        {!flowTab && error && scope !== 'mine' && (
          <div role="alert" className="mt-4 text-xs text-ink-2">
            <p>其余模板没有读到：{error}</p>
            <button onClick={load} className="btn mt-2 h-8">重新读取</button>
          </div>
        )}
        {none && !(!flowTab && (error || (mineError && scope !== 'all'))) && (gallery || flowTab) && (
          <div className="pt-6 text-center text-ink-2">
            <p>{blank || `没有找到${searching ? `「${query.trim()}」` : '内容'}`}</p>
            {!blank && elsewhere > 0 && <button onClick={() => setTab(flowTab ? 'templates' : 'flows')} className="btn mt-3 h-8">{flowTab ? '模板' : '工作流'}里有 {elsewhere} 个</button>}
            {!flowTab && !blank && (scope !== 'all' || cat) && templates > 0 && <button onClick={() => (setCat(''), setScope('all'))} className="btn mt-3 h-8">在全部{scope === 'all' ? '分类' : '模板'}里找</button>}
          </div>
        )}
      </div>
    </aside>
  )
}
