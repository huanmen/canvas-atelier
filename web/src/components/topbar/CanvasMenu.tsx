import { Check, ChevronDown, PencilLine, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { cx } from '../../lib/format'
import { createCanvas, deleteCanvas, openCanvas, renameCanvas } from '../../store/canvas'
import { activeCanvas, useStudio } from '../../store/studio'
import { Popover } from '../ui/Popover'

export function CanvasMenu() {
  const canvases = useStudio((s) => s.spaces[s.userId].canvases)
  const active = useStudio(activeCanvas)
  const [editing, setEditing] = useState<string | null>(null)

  return (
    <Popover
      label="切换画布"
      className="w-72"
      trigger={({ open, toggle }) => (
        <button onClick={toggle} aria-expanded={open} className="btn-quiet max-w-[200px] !text-ink">
          <span className="truncate font-medium">{active.name}</span>
          <ChevronDown size={14} className="shrink-0 text-ink-3" />
        </button>
      )}
    >
      {(close) => (
        <>
          {canvases.map((c) => (
            <div key={c.id} className="group flex items-center rounded-lg hover:bg-hover">
              {editing === c.id ? (
                <input
                  autoFocus
                  defaultValue={c.name}
                  maxLength={24}
                  aria-label="画布名称"
                  className="field m-1 !py-1.5"
                  onBlur={(e) => {
                    renameCanvas(c.id, e.target.value)
                    setEditing(null)
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.currentTarget.blur()}
                />
              ) : (
                <>
                  <button
                    onClick={() => {
                      openCanvas(c.id)
                      close()
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left"
                  >
                    <Check size={14} className={cx('shrink-0 text-accent', c.id !== active.id && 'invisible')} />
                    <span className={cx('truncate', c.id === active.id && 'font-semibold')}>{c.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-ink-3">{c.nodes.length} 张卡片</span>
                  </button>
                  <span className="mr-1 hidden shrink-0 group-focus-within:flex group-hover:flex">
                    <button aria-label={`重命名 ${c.name}`} title="重命名" onClick={() => setEditing(c.id)} className="rounded-md p-1.5 text-ink-3 hover:text-ink">
                      <PencilLine size={14} />
                    </button>
                    {canvases.length > 1 && (
                      <button aria-label={`删除 ${c.name}`} title="删除" onClick={() => deleteCanvas(c.id)} className="rounded-md p-1.5 text-ink-3 hover:text-danger">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </span>
                </>
              )}
            </div>
          ))}
          <div className="my-1.5 border-t border-line" />
          <button
            onClick={() => {
              createCanvas()
              close()
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-hover"
          >
            <Plus size={14} className="text-ink-3" />
            新建空白画布
          </button>
        </>
      )}
    </Popover>
  )
}
