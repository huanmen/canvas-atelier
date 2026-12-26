import { ListChecks } from 'lucide-react'
import { useState } from 'react'
import { cx } from '../../lib/format'
import { TEMPLATE_GROUPS, TEMPLATES, type TemplateGroup } from '../../content/templates'
import { askTemplates } from '../../store/assistant'
import { useStudio } from '../../store/studio'
import { LoadProblem } from '../ui/LoadProblem'
import { TemplateCard } from '../ui/TemplateCard'

/** 写一句需求，结果出现在「AI 助手」对话里 */
function PickForm({ onCancel }: { onCancel: () => void }) {
  const [need, setNeed] = useState('')
  const submit = () => askTemplates(need)
  return (
    <form
      className="mt-3 rounded-xl bg-sunken p-3"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <label className="block">
        <span className="font-semibold">你想做什么？</span>
        <textarea
          autoFocus
          value={need}
          onChange={(e) => setNeed(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            submit()
          }}
          rows={2}
          maxLength={200}
          placeholder="比如：给奶茶店做一张开业海报"
          className="field mt-2 resize-none !bg-panel"
        />
      </label>
      <div className="mt-2 flex gap-2">
        <button type="button" onClick={onCancel} className="btn h-8 flex-1">取消</button>
        <button disabled={!need.trim()} className="btn-primary h-8 flex-1 disabled:opacity-50">开始选</button>
      </div>
    </form>
  )
}

export function TemplateSection() {
  const count = useStudio((s) => s.spaces[s.userId].templateIds.length)
  const [only, setOnly] = useState<TemplateGroup | null>(null)
  const [picking, setPicking] = useState(false)
  return (
    <section aria-label="提示词模板">
      <LoadProblem part="templates" what="已勾选的模板" className="mb-3" />
      <div className="flex items-center justify-between">
        <span className="text-xs tabular-nums text-ink-2">已勾选 {count} / {TEMPLATES.length}</span>
        <button onClick={() => setPicking(!picking)} aria-expanded={picking} className="btn h-8">
          <ListChecks size={14} />
          帮我选模板
        </button>
      </div>
      {picking && <PickForm onCancel={() => setPicking(false)} />}
      <div role="group" aria-label="模板分类" className="mt-3 flex flex-wrap gap-1.5">
        {[null, ...TEMPLATE_GROUPS].map((g) => (
          <button key={g ?? 'all'} aria-pressed={only === g} onClick={() => setOnly(g)} className={cx('rounded-full border px-2.5 py-1 text-xs transition-colors', only === g ? 'border-accent bg-accent-soft font-semibold text-accent' : 'border-line text-ink-2 hover:border-line-strong hover:text-ink')}>
            {g ?? '全部'}
          </button>
        ))}
      </div>
      {TEMPLATE_GROUPS.filter((g) => !only || g === only).map((g) => (
        <div key={g} className="mt-4">
          <h3 className="mb-2 text-xs font-semibold text-ink-2">{g}</h3>
          <div className="grid grid-cols-2 gap-2">
            {TEMPLATES.filter((t) => t.group === g).map((t) => <TemplateCard key={t.id} t={t} />)}
          </div>
        </div>
      ))}
    </section>
  )
}
