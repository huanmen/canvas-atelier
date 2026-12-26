import { ImagePlus, LayoutGrid, Sparkles, Trash2, Type } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cx } from '../../lib/format'
import { uploadFile } from '../../lib/files'
import { reasonOf } from '../../lib/http'
import { NODE_WIDTH, nodeRect, zoomAt } from '../../lib/geometry'
import { loadGallery, templateOf } from '../../content/library'
import { WORKFLOWS } from '../../content/workflows'
import { addGallery, addGen, addMine, addRef, addTemplate, addText, addWorkflow, cancelLink, fitCanvas, insertStarter, LEFT_W, removeNodes, RIGHT_W, select, selection, selectMany, setStage, setView, stopAnimation, tidyUp, toggled, toggleLink, withGroup } from '../../store/canvas'
import { findWork } from '../../store/library'
import { activeCanvas, realId, useStudio } from '../../store/studio'
import { toast } from '../../store/ui'
import type { Viewport } from '../../types'
import { TEMPLATE_DRAG } from '../left/LeftPanel'
import { WORK_DRAG } from '../works/WorksDrawer'
import { Edges } from './Edges'
import { GenCard } from './GenCard'
import { MiniMap } from './MiniMap'
import { RefCard } from './RefCard'
import { TextCard } from './TextCard'

const typing = () => !!document.activeElement?.closest('input,textarea,dialog,[contenteditable]')
const TOOLS = [
  { icon: Sparkles, label: '文字生图', run: () => addGen() },
  { icon: ImagePlus, label: '参考图', run: () => addRef() },
  { icon: Type, label: '文本/分镜', run: () => addText() },
]

export function Stage() {
  const root = useRef<HTMLDivElement>(null)
  const doc = useStudio(activeCanvas)
  const linkFrom = useStudio((s) => s.linkFrom)
  const leftOpen = useStudio((s) => s.leftOpen)
  const rightOpen = useStudio((s) => s.rightOpen)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const [panning, setPanning] = useState(false)
  const [space, setSpace] = useState(false)
  const [dropping, setDropping] = useState(false)
  /** 按住 Alt 拖出来的选框，画布坐标 */
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  /** 正按着 Alt，鼠标左键这时用来框选 */
  const [alt, setAlt] = useState(false)
  const selectedIds = useStudio((s) => s.selectedIds)
  const group = doc.nodes.filter((n) => selectedIds.includes(n.id)).length
  const view = doc.view ?? { x: 0, y: 0, k: 1 }

  const toWorld = (clientX: number, clientY: number) => {
    const r = root.current!.getBoundingClientRect()
    const v = activeCanvas(useStudio.getState()).view ?? view
    return { x: (clientX - r.left - v.x) / v.k, y: (clientY - r.top - v.y) / v.k }
  }

  useEffect(() => {
    setStage(root.current)
    return () => setStage(null)
  }, [])

  // 第一次打开某张画布时自动居中；等一帧让卡片量好高度
  useEffect(() => {
    if (doc.view) return
    const id = requestAnimationFrame(() => fitCanvas(false))
    return () => cancelAnimationFrame(id)
  }, [doc.id, doc.view])

  // 滚轮缩放需要 preventDefault，只能用非被动监听
  useEffect(() => {
    const el = root.current!
    const onWheel = (e: WheelEvent) => {
      const box = (e.target as HTMLElement).closest<HTMLElement>('[data-scroll]')
      if (box && box.scrollHeight > box.clientHeight + 1 && !e.ctrlKey) return
      e.preventDefault()
      stopAnimation()
      const v: Viewport = activeCanvas(useStudio.getState()).view ?? { x: 0, y: 0, k: 1 }
      const r = el.getBoundingClientRect()
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      setView(zoomAt(v, e.clientX - r.left, e.clientY - r.top, v.k * Math.exp(-Math.max(-120, Math.min(120, delta)) * 0.0016)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // 节点编辑器盖在上面时，按键不能动到底下的画布
      if (useStudio.getState().editor.open) return
      // 松开 Alt 时浏览器会把焦点挪到菜单栏，拦下来
      if (e.key === 'Alt') {
        e.preventDefault()
        setAlt(true)
      }
      if (e.key === 'Escape') {
        cancelLink()
        if (useStudio.getState().selectedIds.length && !useStudio.getState().dialog) select(null)
      }
      if (typing()) return
      if (e.code === 'Space' && !(document.activeElement instanceof HTMLButtonElement)) {
        e.preventDefault()
        setSpace(true)
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !useStudio.getState().dialog) removeNodes(selection())
    }
    const up = (e: KeyboardEvent) => (e.code === 'Space' ? setSpace(false) : e.key === 'Alt' && (e.preventDefault(), setAlt(false)))
    const blur = () => (setSpace(false), setAlt(false))
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [])

  // 拉线：跟随指针；在目标卡片上松手即连接，原地松手则进入“再点目标”模式
  useEffect(() => {
    if (!linkFrom) return setCursor(null)
    const move = (e: PointerEvent) => setCursor(toWorld(e.clientX, e.clientY))
    const up = (e: PointerEvent) => {
      const id = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
      if (id && id !== linkFrom) toggleLink(linkFrom, id)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkFrom])

  const startPan = (e: React.PointerEvent) => {
    if (e.button > 1) return
    e.preventDefault()
    window.getSelection()?.removeAllRanges()
    stopAnimation()
    ;(document.activeElement as HTMLElement | null)?.blur()
    const v = activeCanvas(useStudio.getState()).view ?? view
    const from = { x: e.clientX, y: e.clientY }
    let moved = false
    root.current!.setPointerCapture(e.pointerId)
    setPanning(true)
    const move = (ev: PointerEvent) => {
      moved ||= Math.hypot(ev.clientX - from.x, ev.clientY - from.y) > 3
      if (moved) setView({ ...v, x: v.x + ev.clientX - from.x, y: v.y + ev.clientY - from.y })
    }
    const el = root.current!
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setPanning(false)
      if (!moved && !space) {
        select(null)
        cancelLink()
      }
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** 按住 Alt 用左键拖动：碰到的卡片都选中。按住 Shift 时在原来的基础上加减 */
  const startBox = (e: React.PointerEvent) => {
    stopAnimation()
    ;(document.activeElement as HTMLElement | null)?.blur()
    cancelLink()
    const base = e.shiftKey ? selection() : []
    const a = toWorld(e.clientX, e.clientY)
    const el = root.current!
    el.setPointerCapture(e.pointerId)
    let boxed = false
    const move = (ev: PointerEvent) => {
      if (!boxed && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) <= 3) return
      boxed = true
      const b = toWorld(ev.clientX, ev.clientY)
      const r = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
      setBox(r)
      const hits = activeCanvas(useStudio.getState()).nodes.filter((n) => {
        const c = nodeRect(n)
        return c.x < r.x + r.w && r.x < c.x + c.w && c.y < r.y + r.h && r.y < c.y + c.h
      })
      selectMany(hits.length ? toggled(base, withGroup(hits.map((n) => n.id))) : base)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setBox(null)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDropping(false)
    const p = toWorld(e.clientX, e.clientY)
    const dragged = e.dataTransfer.getData(TEMPLATE_DRAG)
    const template = templateOf(dragged)
    const flow = WORKFLOWS.find((w) => w.id === dragged)
    const spot = (type: 'ref' | 'gen') => ({ x: Math.round(p.x - NODE_WIDTH[type] / 2), y: Math.round(p.y - 24) })
    const workId = e.dataTransfer.getData(WORK_DRAG)
    const file = e.dataTransfer.files[0]
    if (template) return addTemplate(template, spot(template.needsRef ? 'ref' : 'gen'))
    if (flow) return addWorkflow(flow, spot(flow.links.length ? 'ref' : 'gen'))
    const own = useStudio.getState().library?.templates.find((t) => t.id === dragged)
    if (own) return addMine(own, spot(own.card.needsRef ? 'ref' : 'gen'))
    if (dragged) {
      const item = (await loadGallery()).items.find((t) => t.id === dragged)
      return item && addGallery(item, spot(item.ref ? 'ref' : 'gen'))
    }
    const at = spot('ref')
    if (workId) {
      const work = findWork(workId)
      if (work) addRef({ kind: 'remote', url: work.url }, at)
    } else if (file) {
      try {
        toast('正在上传图片')
        const canvasId = activeCanvas(useStudio.getState()).id
        const image = await uploadFile(file)
        const s = useStudio.getState()
        if (s.phase !== 'ready') return
        if (activeCanvas(s).id !== realId(canvasId)) return toast('图片传好了，但画布已经切换，请回到原来的画布再拖一次')
        addRef(image, at)
      } catch (err) {
        toast(`图片没有传上去：${reasonOf(err)}`)
      }
    }
  }

  const grid = view.k < 0.65 ? 48 * view.k : 24 * view.k
  const left = leftOpen ? LEFT_W : 0
  const right = rightOpen ? RIGHT_W : 0

  return (
    <div
      ref={root}
      data-testid="stage"
      onPointerDownCapture={(e) => {
        const overlay = (e.target as HTMLElement).closest('[data-overlay]')
        if (e.altKey && e.button === 0 && !overlay) {
          e.preventDefault()
          e.stopPropagation()
          return startBox(e)
        }
        // 按住空格时，卡片上也能平移；但不抢走小地图、工具条的点击
        if (!space || overlay) return
        e.stopPropagation()
        startPan(e)
      }}
      onPointerDown={(e) => {
        if (e.target === root.current || e.button === 1) startPan(e)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setDropping(true)
      }}
      onDragLeave={(e) => !root.current!.contains(e.relatedTarget as Node | null) && setDropping(false)}
      onDrop={(e) => void onDrop(e)}
      className={cx('absolute inset-0 touch-none overflow-hidden bg-canvas select-none', panning ? 'cursor-grabbing' : linkFrom || box || alt ? 'cursor-crosshair' : 'cursor-grab')}
      style={{ backgroundImage: 'radial-gradient(circle, var(--dot) 1.1px, transparent 1.3px)', backgroundSize: `${grid}px ${grid}px`, backgroundPosition: `${view.x}px ${view.y}px` }}
    >
      <div data-testid="world" className={cx('absolute left-0 top-0 size-0 origin-top-left', (space || alt) && 'pointer-events-none')} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, visibility: doc.view ? 'visible' : 'hidden' }}>
        <Edges cursor={cursor} />
        {doc.nodes.map((n) => (n.type === 'text' ? <TextCard key={n.id} node={n} /> : n.type === 'ref' ? <RefCard key={n.id} node={n} /> : <GenCard key={n.id} node={n} />))}
      </div>

      {box && <div data-testid="marquee" className="pointer-events-none absolute z-10 rounded-sm border border-accent bg-accent/10" style={{ left: box.x * view.k + view.x, top: box.y * view.k + view.y, width: box.w * view.k, height: box.h * view.k }} />}

      {/* 画布上的浮层，跟随两侧面板让位 */}
      <div data-overlay className="pointer-events-none absolute inset-y-0 z-10 max-[1079px]:!left-0 max-[1079px]:!right-0" style={{ left, right }}>
        {dropping && <div className="absolute inset-3 rounded-2xl border-2 border-dashed border-accent bg-accent/5" />}

        {doc.nodes.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 pb-16 text-center">
            <div>
              <p className="text-lg font-semibold">从哪里开始都可以</p>
              <p className="mt-1 text-ink-2">点左侧模板放到画布，或者把图片直接拖进来。按住 Alt 拖动鼠标可以框选</p>
            </div>
            <button onClick={insertStarter} className="btn pointer-events-auto">放入一条示例链路</button>
          </div>
        )}

        {linkFrom && (
          <div role="status" className="anim-rise absolute bottom-[76px] left-1/2 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-xl border border-accent bg-raised py-2 pl-4 pr-2 shadow-float">
            选择要连接的卡片，已连上的再点一次会断开
            <button onPointerDown={(e) => e.stopPropagation()} onClick={cancelLink} className="pointer-events-auto rounded-md px-2 py-0.5 font-semibold text-accent hover:bg-accent-soft">取消</button>
          </div>
        )}

        {group > 1 && !linkFrom && !box && (
          <div role="status" className="anim-rise absolute bottom-[76px] left-1/2 flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-xl border border-line bg-raised py-1.5 pl-4 pr-1.5 shadow-float">
            <span className="mr-2">已选 {group} 张，拖任意一张一起移动</span>
            <button onClick={() => removeNodes(selection())} className="btn-quiet pointer-events-auto h-8 !px-2 !text-danger"><Trash2 size={14} />删除</button>
            <button onClick={() => select(null)} className="btn-quiet pointer-events-auto h-8 !px-2">取消选择</button>
          </div>
        )}

        <div className="pointer-events-auto absolute bottom-4 left-4"><MiniMap /></div>

        {/* 只在左右面板之间的可见画布里居中，避免被侧栏挡住 */}
        <div className="@container absolute bottom-4 flex justify-center" style={{ left: Math.max(198, left + 16), right: right + 16 }}>
          <div role="toolbar" aria-label="快捷工具" className="pointer-events-auto flex gap-0.5 rounded-xl border border-line bg-panel p-1 shadow-float">
            {TOOLS.map(({ icon: Icon, label, run }) => (
              <button key={label} onClick={run} aria-label={label} className="btn-quiet h-9 !px-2">
                <Icon size={16} />
                <span className="@max-[450px]:hidden">{label}</span>
              </button>
            ))}
            <button onClick={() => tidyUp()} aria-label="整理排版" className="btn-quiet h-9 !px-2">
              <LayoutGrid size={16} />
              <span className="@max-[450px]:hidden">整理排版</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
