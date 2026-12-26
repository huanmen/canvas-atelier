import { CircleAlert } from 'lucide-react'
import { useState } from 'react'
import { reload } from '../../store/auth'
import { useStudio, type Part } from '../../store/studio'

/** 某一部分没读到时，在它自己的位置说明原因并允许重试。读到了就不显示 */
export function LoadProblem({ part, what, className = '' }: { part: Part; what: string; className?: string }) {
  const reason = useStudio((s) => s.problems[part])
  const [busy, setBusy] = useState(false)
  if (!reason) return null
  return (
    <div role="alert" className={`flex items-start gap-2 rounded-lg bg-sunken px-3 py-2 text-xs text-danger ${className}`}>
      <CircleAlert size={14} className="mt-px shrink-0" />
      <span className="min-w-0 flex-1 break-words">{what}没有读到：{reason}</span>
      <button disabled={busy} onClick={() => (setBusy(true), void reload(part).finally(() => setBusy(false)))} className="shrink-0 font-semibold text-accent disabled:opacity-50">重试</button>
    </div>
  )
}
