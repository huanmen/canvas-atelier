import { Trash2, Ungroup, Workflow } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { lookOf } from '../../content/library'
import { cx } from '../../lib/format'
import { linkProblem, measured, NODE_WIDTH, PORT_Y } from '../../lib/geometry'
import { beginLink, moveNodes, removeNodes, select, selection, selectMany, stopAnimation, toggled, toggleLink, ungroup, withGroup } from '../../store/canvas'
import { openCard } from '../../store/editor'
import { activeCanvas, isAdmin, useStudio } from '../../store/studio'
import type { CanvasNode } from '../../types'

const INTERACTIVE = 'button,input,textarea,select,a,label,[data-nodrag]'

const CORNER = 'flex size-8 items-center justify-center rounded-lg border border-line bg-raised text-ink-3 shadow-card hover:text-ink'

/** 卡片外壳：拖拽、选中、端口、删除。内容由各类型卡片自己渲染 */
export function NodeShell({ node, label, input, locked, children }: { node: CanvasNode; label: string; input: boolean; locked?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const single = useStudio((s) => s.selectedId === node.id)
  const grouped = useStudio((s) => s.selectedIds.includes(node.id))
  const selected = single || grouped
  const hasOut = useStudio((s) => activeCanvas(s).edges.some((e) => e.from === node.id))
  const hasIn = useStudio((s) => activeCanvas(s).edges.some((e) => e.to === node.id))
  const linking = useStudio((s) => s.linkFrom !== null)
  const admin = useStudio(isAdmin)
  const isSource = useStudio((s) => s.linkFrom === node.id)
  const canReceive = useStudio((s) => s.linkFrom !== null && s.linkFrom !== node.id && !linkProblem(activeCanvas(s), s.linkFrom, node.id))

  useEffect(() => {
    const el = ref.current!
    const ro = new ResizeObserver(() => {
      measured.set(node.id, el.offsetHeight)
      window.dispatchEvent(new Event('canvas:measured'))
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      measured.delete(node.id)
    }
  }, [node.id])

  /** 拖动或按方向键时一起动的卡片，和它们的起点 */
  const starts = () => {
    const ids = new Set(withGroup(grouped ? selection() : [node.id]))
    return Object.fromEntries(activeCanvas(useStudio.getState()).nodes.filter((n) => ids.has(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]))
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || linking) return
    const plain = !(e.target as HTMLElement).closest(INTERACTIVE)
    if (plain && e.shiftKey) return selectMany(toggled(selection(), withGroup([node.id])))
    if (!plain || !grouped) select(node.id)
    if (!plain) return
    stopAnimation()
    ;(document.activeElement as HTMLElement | null)?.blur()
    const el = ref.current!
    const from = starts()
    let moved = false
    const k = activeCanvas(useStudio.getState()).view?.k ?? 1
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      moved ||= Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 3
      moveNodes(from, (ev.clientX - e.clientX) / k, (ev.clientY - e.clientY) / k)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      el.style.cursor = ''
      // 在一组里点一下没有拖，就只选这一张
      if (grouped && !moved) select(node.id)
    }
    el.style.cursor = 'grabbing'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== ref.current) return
    const from = useStudio.getState().linkFrom
    if (e.key === 'Enter' && from && from !== node.id) return toggleLink(from, node.id)
    const step = e.shiftKey ? 40 : 10
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!dir) return
    e.preventDefault()
    moveNodes(starts(), dir[0] * step, dir[1] * step)
  }

  return (
    <div
      ref={ref}
      data-node-id={node.id}
      data-node-type={node.type}
      role="group"
      aria-label={label}
      tabIndex={0}
      // 鼠标点击由 onPointerDown 处理，这里只管键盘切过来的
      onFocus={(e) => e.target === ref.current && !linking && !grouped && e.target.matches(':focus-visible') && select(node.id)}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className={cx(
        'group/node absolute left-0 top-0 cursor-grab rounded-2xl border bg-panel shadow-card outline-none transition-[border-color,box-shadow,opacity] duration-150',
        selected ? 'border-accent shadow-float' : 'border-line hover:border-line-strong',
        canReceive && 'cursor-pointer !border-accent ring-4 ring-accent/15',
        linking && !canReceive && !isSource && 'opacity-55',
      )}
      style={{ width: NODE_WIDTH[node.type], transform: `translate(${node.x}px, ${node.y}px)`, zIndex: selected ? 10 : 1 }}
    >
      {children}

      {input && (
        <span
          data-port="in"
          title={node.type === 'gen' ? '从参考图卡的圆点拖到这里' : '可以接收生图卡的成图'}
          className={cx('absolute -left-[7px] size-3.5 rounded-full border-2 transition-transform', hasIn || canReceive ? 'border-accent bg-accent' : 'border-line-strong bg-panel', canReceive && 'scale-125')}
          style={{ top: PORT_Y - 7 }}
        />
      )}
      <button
        data-port="out"
        aria-label={isSource ? '取消连线' : '拉出连线'}
        title="拖到目标卡片，或点一下再点目标卡片。已连上的再点一次就断开"
        onPointerDown={(e) => {
          e.stopPropagation()
          if (e.button !== 0) return
          select(node.id)
          // 拖拽时端口不能捕获指针，否则松手找不到目标卡片
          e.currentTarget.releasePointerCapture?.(e.pointerId)
          if (!isSource) beginLink(node.id)
          else useStudio.setState({ linkFrom: null })
        }}
        onClick={(e) => {
          e.stopPropagation()
          // 键盘触发没有 pointerdown
          if (e.detail === 0) isSource ? useStudio.setState({ linkFrom: null }) : beginLink(node.id)
        }}
        className="group/port absolute -right-[15px] flex size-[30px] cursor-crosshair items-center justify-center rounded-full"
        style={{ top: PORT_Y - 15 }}
      >
        <span className={cx('size-3.5 rounded-full border-2 transition-transform group-hover/port:scale-150', hasOut || isSource ? 'border-accent bg-accent' : 'border-line-strong bg-panel group-hover/port:border-accent', isSource && 'scale-150')} />
      </button>

      <div className={cx('absolute -top-10 right-0 flex gap-1.5 transition-opacity focus-within:opacity-100', single && !locked ? 'opacity-100' : 'pointer-events-none opacity-0')}>
        {admin && node.type === 'gen' && node.source === 'shared' && (
          <button disabled={locked} onClick={() => void openCard(node.id, lookOf(node).name)} aria-label="在高级编辑器里打开" title="在高级节点编辑器里打开：描述、设定和参考图都带过去，画布上的卡片不变" className={CORNER}>
            <Workflow size={15} />
          </button>
        )}
        {node.group && (
          <button disabled={locked} onClick={() => ungroup(node.group!)} aria-label="拆开这套工作流" title="拆开：每张卡片可以单独移动和删除" className={CORNER}>
            <Ungroup size={15} />
          </button>
        )}
        <button disabled={locked} onClick={() => removeNodes([node.id])} aria-label="删除卡片" title={node.group ? '删除整套工作流（Delete）' : '删除（Delete）'} className={cx(CORNER, 'hover:!text-danger')}>
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  )
}
