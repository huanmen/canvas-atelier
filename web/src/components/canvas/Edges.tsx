import { Pencil, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { cx } from '../../lib/format'
import { curve, inPort, nodeRect, outPort, route, type Rect } from '../../lib/geometry'
import { labelEdge, unlink } from '../../store/canvas'
import { jobIdsOf } from '../../store/jobs'
import { activeCanvas, useStudio } from '../../store/studio'
import type { Edge } from '../../types'

/** 连线中点上的名字。平时只显示写了字的；鼠标移到线上时出现改名和断开 */
function EdgeTag({ edge, at, hover, onHover }: { edge: Edge; at: { x: number; y: number }; hover: boolean; onHover: (on: boolean) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const editing = draft !== null
  const small = 'flex size-6 shrink-0 items-center justify-center rounded-full text-ink-3'
  return (
    <div
      data-edge-tag={edge.id}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onPointerDown={(e) => e.stopPropagation()}
      className={cx('absolute flex h-7 -translate-x-1/2 -translate-y-1/2 items-center rounded-full border border-line bg-raised px-0.5 shadow-card transition-opacity focus-within:opacity-100', edge.label || hover || editing ? 'pointer-events-auto' : 'pointer-events-none opacity-0 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100')}
      style={{ left: at.x, top: at.y }}
    >
      {editing ? (
        <input
          autoFocus
          value={draft}
          maxLength={24}
          aria-label="连线名称"
          placeholder="给连线起个名字"
          onFocus={(e) => ((cancelled.current = false), e.target.select())}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
            e.stopPropagation()
            cancelled.current = e.key === 'Escape'
            e.currentTarget.blur()
          }}
          onBlur={() => {
            if (!cancelled.current) labelEdge(edge.id, draft)
            setDraft(null)
          }}
          className="min-w-[112px] max-w-[220px] rounded-full bg-transparent px-2 text-xs outline-none [field-sizing:content]"
        />
      ) : (
        <>
          <button onClick={() => setDraft(edge.label ?? '')} title={edge.label ? '点一下改名' : '给连线起个名字'} aria-label={edge.label ? `连线「${edge.label}」，点一下改名` : '给连线起名'} className={cx(edge.label ? 'max-w-[150px] truncate rounded-full px-2 text-xs text-ink-2 hover:text-accent' : cx(small, 'hover:text-accent'))}>
            {edge.label ?? <Pencil size={12} />}
          </button>
          <button onClick={() => unlink(edge.id)} title="断开连线" aria-label="断开连线" className={cx(small, 'hover:text-danger focus-visible:!w-6', edge.label && !hover && '!w-0 overflow-hidden')}><X size={13} /></button>
        </>
      )}
    </div>
  )
}

const FRAME = 18
/** 一套工作流外面的虚线框 */
const around = (rects: Rect[]) => {
  const x = Math.min(...rects.map((r) => r.x)) - FRAME
  const y = Math.min(...rects.map((r) => r.y)) - FRAME
  return { x, y, width: Math.max(...rects.map((r) => r.x + r.w)) + FRAME - x, height: Math.max(...rects.map((r) => r.y + r.h)) + FRAME - y }
}

export function Edges({ cursor }: { cursor: { x: number; y: number } | null }) {
  const { nodes, edges } = useStudio(activeCanvas)
  const linkFrom = useStudio((s) => s.linkFrom)
  const selectedId = useStudio((s) => s.selectedId)
  const selectedIds = useStudio((s) => s.selectedIds)
  const jobs = useStudio((s) => s.jobs)
  const [hover, setHover] = useState('')
  // 卡片高度变了，绕行的路线也要跟着变
  const [size, setSize] = useState(0)
  useEffect(() => {
    let frame = 0
    const again = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setSize((n) => n + 1))
    }
    window.addEventListener('canvas:measured', again)
    return () => (cancelAnimationFrame(frame), window.removeEventListener('canvas:measured', again))
  }, [])

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const lines = useMemo(() => {
    const walls = nodes.map(nodeRect)
    return edges.flatMap((edge, i) => {
      const from = byId.get(edge.from)
      const to = byId.get(edge.to)
      return from && to ? [{ edge, from, to, ...route(outPort(from), inPort(to), walls, (i % 4) * 5) }] : []
    })
    // size 变了说明 nodeRect 的结果变了
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges, byId, size])
  const frames = useMemo(() => {
    const groups = new Map<string, Rect[]>()
    for (const n of nodes) if (n.group) groups.set(n.group, [...(groups.get(n.group) ?? []), nodeRect(n)])
    return [...groups].filter(([, rects]) => rects.length > 1).map(([id, rects]) => ({ id, ...around(rects) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, size])

  const lit = (id: string) => id === selectedId || selectedIds.includes(id)
  const running = new Set(jobs.filter((j) => j.status === 'running').map((j) => j.id))
  const source = linkFrom ? byId.get(linkFrom) : null

  return (
    <>
      <svg className="pointer-events-none absolute left-0 top-0 size-px overflow-visible">
        {frames.map(({ id, ...box }) => <rect key={id} data-group={id} {...box} rx={24} fill="var(--accent)" fillOpacity={0.03} stroke="var(--line-strong)" strokeWidth={1.5} strokeDasharray="6 6" />)}
        {lines.map(({ edge, from, to, d }) => {
          const busy = to.type === 'gen' && jobIdsOf(to).some((id) => running.has(id))
          return (
            <g key={edge.id} data-edge={edge.id} onPointerEnter={() => setHover(edge.id)} onPointerLeave={() => setHover('')}>
              <path d={d} fill="none" stroke="transparent" strokeWidth={22} className="pointer-events-auto" />
              <path d={d} fill="none" strokeWidth={busy ? 2.5 : 2} strokeLinecap="round" className={cx('transition-[stroke]', busy && 'anim-flow')} stroke={busy || hover === edge.id || lit(from.id) || lit(to.id) ? 'var(--accent)' : 'var(--edge)'} />
            </g>
          )
        })}
        {source && cursor && <path d={curve(outPort(source), cursor)} fill="none" stroke="var(--accent)" strokeWidth={2} className="anim-flow" />}
      </svg>
      {lines.map(({ edge, mid }) => <EdgeTag key={edge.id} edge={edge} at={mid} hover={hover === edge.id} onHover={(on) => setHover(on ? edge.id : '')} />)}
    </>
  )
}
