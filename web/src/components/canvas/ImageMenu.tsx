import { Download, Expand, Info, ZoomIn } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { SAVE_AS } from '../../lib/files'
import { cx } from '../../lib/format'
import { useStudio, type Picture } from '../../store/studio'
import { openDialog, saveImage } from '../../store/ui'
import { MenuItem } from '../ui/Popover'

function Menu({ at, picture, onUpscale, onClose }: { at: { x: number; y: number }; picture: Picture; onUpscale?: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState(at)

  // 靠近窗口边上时往里收
  useLayoutEffect(() => {
    const { width, height } = ref.current!.getBoundingClientRect()
    setPos({ x: Math.max(8, Math.min(at.x, innerWidth - width - 8)), y: Math.max(8, Math.min(at.y, innerHeight - height - 8)) })
    ref.current!.querySelector('button')?.focus()
  }, [at])
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return e.stopPropagation(), onClose()
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const items = [...ref.current!.querySelectorAll('button')]
      items[(items.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('wheel', onClose, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('wheel', onClose, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [onClose])

  const run = (fn: () => void) => () => (onClose(), fn())
  return createPortal(
    // 菜单画在页面最外层，但点击仍会按组件关系传回图片和卡片，在这里拦住
    <div ref={ref} role="menu" aria-label="图片" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="anim-rise fixed z-50 w-60 rounded-xl border border-line bg-raised p-1.5 text-[13px] text-ink shadow-float" style={{ left: pos.x, top: pos.y }}>
      <MenuItem icon={<Expand size={15} />} onClick={run(() => openDialog({ kind: 'image', picture }))}>预览图片</MenuItem>
      <div role="group" aria-label="下载图片" className="flex items-center gap-2.5 px-2.5 py-1">
        <Download size={15} className="shrink-0" />
        <span className="flex-1 whitespace-nowrap">下载图片</span>
        {SAVE_AS.map((f) => <button key={f.value} title={f.hint} aria-label={`下载 ${f.label}`} onClick={run(() => void saveImage(picture.url, picture.name, f.value))} className="-mx-1 rounded-md px-1.5 py-1 text-xs font-medium text-ink-2 hover:bg-hover hover:text-accent">{f.label}</button>)}
      </div>
      {onUpscale && <MenuItem icon={<ZoomIn size={15} />} onClick={run(onUpscale)}>等比放大</MenuItem>}
      <MenuItem icon={<Info size={15} />} onClick={run(() => openDialog({ kind: 'image', picture, info: true }))}>查看图片信息</MenuItem>
    </div>,
    document.body,
  )
}

/** 卡片上的图。按住能拖动卡片，点一下出菜单 */
export function PictureButton({ picture, disabled, onUpscale, className, style, children }: { picture: Picture; disabled?: boolean; onUpscale?: () => void; className?: string; style?: React.CSSProperties; children: ReactNode }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const from = useRef({ x: 0, y: 0 })
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-haspopup="menu"
      aria-expanded={!!at}
      aria-label={`${picture.name}，点开图片菜单`}
      onPointerDown={(e) => (from.current = { x: e.clientX, y: e.clientY })}
      onClick={(e) => {
        const s = useStudio.getState()
        if (disabled || e.altKey || e.shiftKey || s.linkFrom || s.selectedIds.length || Math.hypot(e.clientX - from.current.x, e.clientY - from.current.y) > 3) return
        setAt({ x: e.clientX + 4, y: e.clientY + 4 })
      }}
      onKeyDown={(e) => {
        if (disabled || e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
        e.preventDefault()
        e.stopPropagation()
        const r = e.currentTarget.getBoundingClientRect()
        setAt({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
      }}
      className={cx(!disabled && 'cursor-pointer', className)}
      style={style}
    >
      {children}
      {at && <Menu at={at} picture={picture} onUpscale={onUpscale} onClose={() => setAt(null)} />}
    </div>
  )
}
