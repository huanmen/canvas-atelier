import { Eye, Wrench } from 'lucide-react'
import { cx } from '../../lib/format'
import type { ChannelModel } from '../../types'

const CAPS = [
  { key: 'supportsTools', name: '工具调用', Icon: Wrench },
  { key: 'supportsImageInput', name: '识图', Icon: Eye },
] as const

export type CapKey = (typeof CAPS)[number]['key']

/** 扳手 = 工具调用，眼睛 = 识图。没有时变红并加一道斜杠，不只靠颜色区分 */
export function CapIcons({ model, onToggle }: { model: ChannelModel; onToggle?: (key: CapKey) => void }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {CAPS.map(({ key, name, Icon }) => {
        const on = model[key]
        const text = `${on ? '支持' : '不支持'}${name}`
        const icon = (
          <Icon size={13} aria-hidden>
            {!on && <path d="M3 3 21 21" />}
          </Icon>
        )
        const cls = cx('inline-flex', on ? 'text-ink-2' : 'text-danger')
        return onToggle ? (
          <button key={key} type="button" aria-pressed={on} aria-label={`${model.label}：${name}`} title={`${text}，点一下更正`} data-cap={key} data-on={on} onClick={() => onToggle(key)} className={cx(cls, 'rounded p-1 hover:bg-hover')}>
            {icon}
          </button>
        ) : (
          <span key={key} role="img" aria-label={text} title={text} data-cap={key} data-on={on} className={cls}>
            {icon}
          </span>
        )
      })}
    </span>
  )
}
