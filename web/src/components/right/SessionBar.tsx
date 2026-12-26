import { Check, History, Plus } from 'lucide-react'
import { cx, timeAgo } from '../../lib/format'
import { activeSession, useStudio } from '../../store/studio'
import { newSession, openSession } from '../../store/sessions'
import { MenuList } from '../ui/Picker'
import { Popover } from '../ui/Popover'

/** 对话上方：当前会话名、历史记录、新建会话 */
export function SessionBar() {
  const sessions = useStudio((s) => s.chats[s.userId].sessions)
  const current = useStudio(activeSession)
  // 没说过话的新会话不算历史，只有正开着的那个例外
  const list = sessions.filter((c) => !c.local || c.messages.length || c.id === current.id).sort((a, b) => b.updatedAt - a.updatedAt)
  return (
    <div data-testid="session-bar" className="relative flex h-10 shrink-0 items-center gap-0.5 border-b border-line pl-4 pr-2">
      <h2 title={current.title} className="min-w-0 flex-1 truncate font-medium">{current.title}</h2>
      <Popover
        label="历史记录"
        rootClassName="!static"
        className="left-3 right-3 !mt-1 max-h-[min(360px,50dvh)] overflow-y-auto"
        trigger={({ open, toggle }) => (
          <button onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-label="历史记录" title="历史记录" className="btn-quiet h-7 !gap-1 text-xs">
            <History size={14} />
            历史
          </button>
        )}
      >
        {(close) => (
          <MenuList>
            {list.map((c) => (
              <button
                key={c.id}
                data-testid="session"
                aria-pressed={c.id === current.id}
                onClick={() => {
                  openSession(c.id)
                  close()
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-hover"
              >
                <Check size={14} className={cx('shrink-0 text-accent', c.id !== current.id && 'invisible')} />
                <span className={cx('min-w-0 flex-1 truncate', c.id === current.id && 'font-semibold')}>{c.title}</span>
                <span className="shrink-0 text-xs text-ink-3">{c.local && !c.messages.length ? '还没开始' : timeAgo(c.updatedAt)}</span>
              </button>
            ))}
          </MenuList>
        )}
      </Popover>
      <button onClick={newSession} aria-label="新建会话" title="新建会话" className="btn-quiet h-7 !gap-1 text-xs">
        <Plus size={14} />
        新建
      </button>
    </div>
  )
}
