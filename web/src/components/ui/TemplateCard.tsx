import { cx } from '../../lib/format'
import type { PromptTemplate } from '../../content/templates'
import { useStudio } from '../../store/studio'
import { openDialog, toggleTemplate } from '../../store/ui'

/** 模板卡片：标题这一行负责勾选，下面的说明负责打开正文。设置页和对话里共用 */
export function TemplateCard({ t }: { t: PromptTemplate }) {
  const on = useStudio((s) => s.spaces[s.userId].templateIds.includes(t.id))
  return (
    <article data-testid="template" className={cx('flex flex-col rounded-xl border transition-colors', on ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong')}>
      <label className="flex cursor-pointer items-start gap-2 px-3 pb-1 pt-2.5 font-semibold">
        <input type="checkbox" checked={on} onChange={() => toggleTemplate(t.id)} className="mt-[3px] shrink-0 accent-[var(--accent)]" />
        {t.name}
      </label>
      <button onClick={() => openDialog({ kind: 'template', id: t.id })} title="查看模板正文" aria-label={`查看模板：${t.name}`} className="flex-1 rounded-b-xl px-3 pb-2.5 text-left align-top text-xs text-ink-2 hover:text-ink">
        <span className="block h-full">{t.intro}</span>
      </button>
    </article>
  )
}
