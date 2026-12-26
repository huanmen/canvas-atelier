import { Maximize, Minus, Plus } from 'lucide-react'
import { useEffect, useReducer, useRef } from 'react'
import { bounds, MAX_ZOOM, MIN_ZOOM, nodeRect } from '../../lib/geometry'
import { fitCanvas, insets, setView, stageSize, stopAnimation, zoomTo } from '../../store/canvas'
import { activeCanvas, useStudio } from '../../store/studio'

const W = 168
const H = 104

/** 小地图 + 缩放条。点击或拖动小地图可直接跳转 */
export function MiniMap() {
  const doc = useStudio(activeCanvas)
  const selectedId = useStudio((s) => s.selectedId)
  const selectedIds = useStudio((s) => s.selectedIds)
  const [, refresh] = useReducer((n: number) => n + 1, 0)
  const svg = useRef<SVGSVGElement>(null)
  useEffect(() => {
    window.addEventListener('canvas:measured', refresh)
    window.addEventListener('resize', refresh)
    return () => {
      window.removeEventListener('canvas:measured', refresh)
      window.removeEventListener('resize', refresh)
    }
  }, [])

  const v = doc.view ?? { x: 0, y: 0, k: 1 }
  const size = stageSize()
  const i = insets()
  // 只算没被两侧面板遮住的区域
  const eye = { x: (i.left - 28 - v.x) / v.k, y: -v.y / v.k, w: (size.w - i.left - i.right + 56) / v.k, h: size.h / v.k }
  const b = bounds(doc.nodes) ?? eye
  const x0 = Math.min(b.x, eye.x)
  const y0 = Math.min(b.y, eye.y)
  const ww = Math.max(b.x + b.w, eye.x + eye.w) - x0
  const wh = Math.max(b.y + b.h, eye.y + eye.h) - y0
  const k = Math.min((W - 12) / ww, (H - 12) / wh)
  const ox = (W - ww * k) / 2 - x0 * k
  const oy = (H - wh * k) / 2 - y0 * k

  const jump = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect()
    const wx = (e.clientX - r.left - ox) / k
    const wy = (e.clientY - r.top - oy) / k
    setView({ k: v.k, x: v.x + (eye.x + eye.w / 2 - wx) * v.k, y: v.y + (eye.y + eye.h / 2 - wy) * v.k })
  }

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-panel shadow-card" style={{ width: W + 2 }}>
      <svg
        ref={svg}
        data-testid="minimap"
        width={W}
        height={H}
        role="img"
        aria-label="小地图，拖动可移动画布"
        className="block cursor-pointer touch-none bg-sunken max-sm:hidden"
        onPointerDown={(e) => {
          stopAnimation()
          e.currentTarget.setPointerCapture(e.pointerId)
          jump(e)
        }}
        onPointerMove={(e) => e.buttons === 1 && jump(e)}
      >
        {doc.nodes.map((n) => {
          const r = nodeRect(n)
          return <rect key={n.id} data-mini={n.id} x={r.x * k + ox} y={r.y * k + oy} width={Math.max(3, r.w * k)} height={Math.max(3, r.h * k)} rx={2} fill={n.id === selectedId || selectedIds.includes(n.id) ? 'var(--accent)' : n.type === 'gen' ? 'var(--ink-3)' : 'var(--edge)'} />
        })}
        <rect x={eye.x * k + ox} y={eye.y * k + oy} width={eye.w * k} height={eye.h * k} rx={3} fill="var(--accent)" fillOpacity={0.07} stroke="var(--accent)" strokeWidth={1.25} />
      </svg>
      <div className="flex items-center border-t border-line p-1">
        <button onClick={() => zoomTo(v.k / 1.2)} disabled={v.k <= MIN_ZOOM} aria-label="缩小" className="btn-quiet size-7 !px-0 disabled:opacity-40"><Minus size={14} /></button>
        <button onClick={() => zoomTo(1)} title="回到 100%" data-testid="zoom" className="btn-quiet h-7 flex-1 !px-0 text-xs tabular-nums">{Math.round(v.k * 100)}%</button>
        <button onClick={() => zoomTo(v.k * 1.2)} disabled={v.k >= MAX_ZOOM} aria-label="放大" className="btn-quiet size-7 !px-0 disabled:opacity-40"><Plus size={14} /></button>
        <button onClick={() => fitCanvas()} aria-label="适应画布" title="适应画布" className="btn-quiet size-7 !px-0"><Maximize size={14} /></button>
      </div>
    </div>
  )
}
