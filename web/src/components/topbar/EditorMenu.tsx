import { ChevronDown, FolderOpen } from 'lucide-react'
import { lookOf } from '../../content/library'
import { FLOW_KINDS, WORKFLOWS } from '../../content/workflows'
import { openCard, openFlow, opens } from '../../store/editor'
import { activeCanvas, useStudio } from '../../store/studio'
import { GenMark } from '../ui/GenMark'
import { MenuItem, Popover } from '../ui/Popover'

const Heading = ({ children }: { children: string }) => <p className="px-2.5 pb-1 pt-3 text-xs font-semibold text-ink-3 first:pt-1">{children}</p>

/** 编辑器里的「打开工作流」：画布上的生图卡，和自带的工作流 */
export function EditorMenu() {
  const doc = useStudio(activeCanvas)
  const cards = doc.nodes.flatMap((n) => (n.type === 'gen' && n.source === 'shared' ? [n] : []))
  return (
    <Popover
      label="打开工作流" className="max-h-[min(70vh,560px)] w-72 overflow-y-auto"
      trigger={({ open, toggle }) => (
        <button onClick={toggle} aria-expanded={open} aria-haspopup="dialog" title="在编辑器的新标签里打开，原来开着的不动" className="btn-quiet">
          <FolderOpen size={16} />
          打开工作流
          <ChevronDown size={14} />
        </button>
      )}
    >
      {(close) => (
        <>
          {cards.length > 0 && <Heading>这张画布上的卡片</Heading>}
          {cards.map((n) => <MenuItem key={n.id} icon={<GenMark of={n} size={18} />} hint={n.prompt.replace(/\s+/g, ' ').slice(0, 8)} onClick={() => (close(), void openCard(n.id, lookOf(n).name))}>{lookOf(n).name}</MenuItem>)}
          {FLOW_KINDS.map((kind) => {
            const flows = WORKFLOWS.filter((f) => f.kind === kind && opens(f))
            return flows.length > 0 && <div key={kind}><Heading>{kind}</Heading>{flows.map((f) => <MenuItem key={f.id} onClick={() => (close(), openFlow(f))}>{f.name}</MenuItem>)}</div>
          })}
        </>
      )}
    </Popover>
  )
}
