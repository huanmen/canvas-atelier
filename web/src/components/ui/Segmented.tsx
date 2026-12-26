import type { ReactNode } from 'react'
import { cx } from '../../lib/format'

interface Props<T extends string> {
  value: T
  options: { value: T; label: ReactNode; title?: string }[]
  onChange: (v: T) => void
  label: string
  className?: string
}

export function Segmented<T extends string>({ value, options, onChange, label, className }: Props<T>) {
  return (
    <div role="group" aria-label={label} className={cx('flex rounded-lg bg-sunken p-0.5', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          title={o.title}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cx(
            'flex h-7 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs transition-colors',
            o.value === value ? 'bg-raised font-semibold text-ink shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.05)]' : 'text-ink-2 hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
