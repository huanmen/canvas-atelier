import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import { cx } from '../../lib/format'
import { isActive } from '../../lib/gpu'
import { useStudio } from '../../store/studio'
import { ChatTab } from './ChatTab'
import { JobsTab } from './JobsTab'
import { SettingsTab } from './SettingsTab'

export function RightPanel() {
  const open = useStudio((s) => s.rightOpen)
  const tab = useStudio((s) => s.rightTab)
  const activeCount = useStudio((s) => s.jobs.filter(isActive).length)

  if (!open)
    return (
      <button onClick={() => useStudio.setState({ rightOpen: true })} aria-label="展开右侧面板" className="absolute right-3 top-3 z-20 flex h-9 items-center gap-2 rounded-lg border border-line bg-panel px-3 text-ink-2 shadow-card hover:text-ink">
        <PanelRightOpen size={16} />
        AI 助手
        {activeCount > 0 && <span className="rounded-full bg-live-soft px-1.5 text-xs font-semibold text-live">{activeCount}</span>}
      </button>
    )

  return (
    <aside aria-label="AI 助手与任务" className="absolute inset-y-0 right-0 z-20 flex w-[332px] max-w-full flex-col border-l border-line bg-panel max-[1079px]:shadow-float">
      <div className="flex items-center justify-between border-b border-line pl-4 pr-2">
        <div role="tablist" className="flex gap-5">
          {([['chat', 'AI 助手'], ['jobs', '我的任务'], ['settings', '设置']] as const).map(([value, label]) => (
            <button
              key={value}
              role="tab"
              aria-selected={tab === value}
              onClick={() => useStudio.setState({ rightTab: value })}
              className={cx('-mb-px flex h-12 items-center gap-1.5 border-b-2 text-[14px] transition-colors', tab === value ? 'border-ink font-semibold text-ink' : 'border-transparent text-ink-2 hover:text-ink')}
            >
              {label}
              {value === 'jobs' && activeCount > 0 && <span className="rounded-full bg-live-soft px-1.5 text-xs font-semibold tabular-nums text-live">{activeCount}</span>}
            </button>
          ))}
        </div>
        <button onClick={() => useStudio.setState({ rightOpen: false })} aria-label="收起右侧面板" title="收起" className="btn-quiet size-8 !px-0">
          <PanelRightClose size={17} />
        </button>
      </div>
      {tab === 'chat' ? <ChatTab /> : tab === 'jobs' ? <JobsTab /> : <SettingsTab />}
    </aside>
  )
}
