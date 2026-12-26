import { Copy } from 'lucide-react'
import { TEMPLATE_MAP } from '../../content/templates'
import { useStudio } from '../../store/studio'
import { closeDialog, toast, toggleTemplate } from '../../store/ui'
import { Dialog } from '../ui/Dialog'

export function TemplateDialog({ id }: { id: string }) {
  const on = useStudio((s) => s.spaces[s.userId].templateIds.includes(id))
  const t = TEMPLATE_MAP.get(id)
  if (!t) return null
  const copy = () => navigator.clipboard.writeText(t.body).then(() => (closeDialog(), toast('已复制模板正文')), () => (closeDialog(), toast('浏览器不让复制，请手动选中文字')))
  return (
    <Dialog title={t.name} onClose={closeDialog} width={560} bare>
      <header className="px-6 pb-4 pr-14 pt-5">
        <p className="text-xs text-ink-3">{t.group}</p>
        <h2 className="mt-0.5 text-lg font-semibold leading-snug">{t.name}</h2>
        <p className="mt-1 text-ink-2">{t.intro}</p>
      </header>
      <p tabIndex={0} aria-label="模板正文" className="mx-6 min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl bg-sunken px-4 py-3 leading-relaxed">{t.body}</p>
      <footer className="flex items-center justify-between px-6 py-4">
        <label className="flex cursor-pointer items-center gap-2 font-medium">
          <input type="checkbox" checked={on} onChange={() => toggleTemplate(t.id)} className="size-4 accent-[var(--accent)]" />
          勾选这个模板
        </label>
        <button onClick={copy} className="btn"><Copy size={14} />复制正文</button>
      </footer>
    </Dialog>
  )
}
