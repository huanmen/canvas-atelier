import { ChevronDown } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cx } from '../../lib/format'
import { groupModels, type ModelOption } from '../../lib/models'
import { CapIcons } from './CapIcons'
import { Popover } from './Popover'

/** 菜单内容：打开时落到当前项，方向键移动，关闭后把焦点还给触发按钮 */
export function MenuList({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const trigger = document.activeElement as HTMLElement | null
    ;(el.querySelector<HTMLElement>('[aria-pressed="true"]') ?? el.querySelector<HTMLElement>('button'))?.focus()
    return () => {
      if (el.contains(document.activeElement)) trigger?.focus()
    }
  }, [])
  return (
    <div
      ref={ref}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const items = [...ref.current!.querySelectorAll<HTMLElement>('button')]
        const at = items.indexOf(document.activeElement as HTMLElement)
        items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      }}
    >
      {children}
    </div>
  )
}

export const MenuHeading = ({ children }: { children: ReactNode }) => <p className="truncate px-2.5 pb-1 pt-2 text-xs text-ink-3">{children}</p>

export function MenuOption({ selected, disabled, onClick, children, after }: { selected?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode; after?: ReactNode }) {
  return (
    <button aria-pressed={selected} disabled={disabled} onClick={onClick} className={cx('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left', disabled ? 'text-ink-3' : 'hover:bg-hover', selected && !disabled && 'bg-accent-soft font-medium text-accent')}>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {after}
    </button>
  )
}

/** 分组名 + 模型名。公益模型归在一组，不写渠道；自己的接口写接口名 */
export function ModelList({ models, current, onPick, caps }: { models: ModelOption[]; current?: string; onPick: (key: string) => void; caps?: boolean }) {
  return groupModels(models).map((g) => (
    <div key={g.id} role="group" aria-label={g.name}>
      <MenuHeading>{g.name}</MenuHeading>
      {g.items.map((m) => (
        <MenuOption key={m.key} selected={m.key === current} onClick={() => onPick(m.key)} after={caps && <CapIcons model={m.model} />}>
          <span title={m.label}>{m.label}</span>
        </MenuOption>
      ))}
    </div>
  ))
}

/** 对话框上方的选择器。模型和思考强度共用这一个样式，菜单一律向上展开 */
export function Picker({ label, value, after, align, rootClassName, className, children }: {
  label: string
  value: string
  after?: ReactNode
  align?: 'left' | 'right'
  rootClassName?: string
  className?: string
  children: (close: () => void) => ReactNode
}) {
  return (
    <Popover
      up
      label={label}
      align={align}
      rootClassName={rootClassName}
      className={cx('max-h-[min(340px,45dvh)] overflow-y-auto', className)}
      trigger={({ open, toggle }) => (
        <button onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}：${value}`} className={cx('flex h-8 w-full items-center gap-1.5 rounded-lg border bg-panel px-2 text-xs transition-colors', open ? 'border-accent' : 'border-line hover:border-line-strong')}>
          <span className="min-w-0 flex-1 truncate text-left" title={value}>{value}</span>
          {after}
          <ChevronDown size={12} className="shrink-0 text-ink-3" />
        </button>
      )}
    >
      {(close) => <MenuList>{children(close)}</MenuList>}
    </Popover>
  )
}
