import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cx } from '../../lib/format'

interface Props {
  trigger: (p: { open: boolean; toggle: () => void }) => ReactNode
  children: (close: () => void) => ReactNode
  align?: 'left' | 'right' | 'center'
  className?: string
  /** 触发按钮外层，用来控制它在一行里占多宽 */
  rootClassName?: string
  label: string
  up?: boolean
}

/** 点外面或按 Esc 关闭的弹层 */
export function Popover({ trigger, children, align = 'left', className, rootClassName, label, up }: Props) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
      root.current?.querySelector<HTMLElement>('button')?.focus()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div ref={root} className={cx('relative', rootClassName)}>
      {trigger({ open, toggle: () => setOpen((v) => !v) })}
      {open && (
        <div
          role="dialog"
          aria-label={label}
          data-scroll
          data-nodrag
          className={cx(
            'absolute z-50 rounded-xl border border-line bg-raised p-1.5 shadow-float',
            up ? 'bottom-full mb-2' : 'top-full mt-2.5',
            align === 'left' && 'left-0',
            align === 'right' && 'right-0',
            align === 'center' && 'left-1/2 -translate-x-1/2',
            className,
          )}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}

export function MenuItem({ icon, children, hint, active, onClick }: { icon?: ReactNode; children: ReactNode; hint?: ReactNode; active?: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-current={active || undefined} className={cx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-hover', active && 'bg-accent-soft font-medium text-accent')}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-xs font-normal text-ink-3">{hint}</span>}
    </button>
  )
}
