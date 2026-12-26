import { LoaderCircle, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { reasonOf } from '../../lib/http'
import { templateCardOf } from '../../store/jobs'
import { deleteMyTemplate, saveMyTemplate, updateMyTemplate } from '../../store/library'
import { activeCanvas, isAdmin, useStudio } from '../../store/studio'
import { closeDialog, toast } from '../../store/ui'
import { Art } from '../ui/Art'
import { Dialog } from '../ui/Dialog'

interface Form {
  title: string
  image: string
  name: string
  shared: boolean
  notes: string[]
  save: (name: string, shared: boolean) => Promise<void>
  done: (name: string) => string
  remove?: () => Promise<void>
}

function TemplateForm({ title, image, name: first, shared: open, notes, save, done, remove }: Form) {
  const admin = useStudio(isAdmin)
  const [name, setName] = useState(first)
  const [shared, setShared] = useState(open)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (work: () => Promise<void>, message: string) => {
    setBusy(true)
    setError(null)
    try {
      await work()
      closeDialog()
      toast(message)
    } catch (err) {
      setError(reasonOf(err))
      setBusy(false)
    }
  }
  return (
    <Dialog title={title} onClose={closeDialog} width={460}>
      <form
        className="flex gap-4 px-6 pb-6 max-sm:flex-col"
        onSubmit={(e) => {
          e.preventDefault()
          void run(() => save(name.trim(), shared), done(name.trim()))
        }}
      >
        <Art source={{ kind: 'remote', url: image }} thumb alt="模板的效果图" className="size-32 shrink-0 rounded-lg bg-sunken object-cover ring-1 ring-line" />
        <div className="min-w-0 flex-1 space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-ink-2">模板名</span>
            <input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className="field" />
          </label>
          {admin && (
            <label className="flex cursor-pointer items-start gap-2">
              <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="mt-[3px] accent-[var(--accent)]" />
              <span>所有人可用<span className="block text-xs text-ink-3">大家会看到效果图和描述，存着的人仍然是你</span></span>
            </label>
          )}
          {notes.map((n) => <p key={n} className="text-xs text-ink-3">{n}</p>)}
          {error && <p role="alert" className="text-danger">{error}</p>}
          {asking ? (
            <div role="alert" className="rounded-lg bg-sunken p-3">
              <p>删掉以后不能恢复，已经放到画布上的卡片不受影响。</p>
              <div className="mt-2 flex gap-2">
                <button type="button" onClick={() => setAsking(false)} className="btn h-8">先不删</button>
                <button type="button" disabled={busy} onClick={() => void run(remove!, `已删除模板「${first}」`)} className="btn h-8 !border-transparent !bg-seal !text-white disabled:opacity-60">删除模板</button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <button disabled={busy || !name.trim()} className="btn-primary flex-1 disabled:opacity-50">{busy && <LoaderCircle size={14} className="animate-spin" />}保存</button>
              {remove && <button type="button" onClick={() => setAsking(true)} className="btn !text-danger"><Trash2 size={14} />删除</button>}
            </div>
          )}
        </div>
      </form>
    </Dialog>
  )
}

/** 把一张画好的卡存成模板 */
export function SaveTemplateDialog({ nodeId }: { nodeId: string }) {
  const doc = useStudio(activeCanvas)
  const node = doc.nodes.find((n) => n.id === nodeId)
  // 打开以后卡片可能又画好一张，存的是打开时看到的那一张
  const [seen] = useState(() => (node?.type === 'gen' && node.result ? { image: node.result.url, card: templateCardOf(doc, node) } : null))
  if (!seen) return null
  const { image, card } = seen
  return (
    <TemplateForm
      title="存为模板"
      image={image}
      name={card.prompt.replace(/@\S+/g, '').trim().split(/[，。；,;.！!\n]/)[0].slice(0, 16)}
      shared={false}
      notes={card.needsRef ? ['参考图不会存进去，用的时候放自己的图。'] : []}
      save={(name, shared) => saveMyTemplate({ name, shared, image, card })}
      done={(name) => `「${name}」已存进左侧的「我的模板」`}
    />
  )
}

export function EditTemplateDialog({ id }: { id: string }) {
  const found = useStudio((s) => s.library?.templates.find((t) => t.id === id && t.mine))
  const [t] = useState(found)
  if (!t) return null
  return <TemplateForm title="模板信息" image={t.preview} name={t.name} shared={t.shared} notes={[]} save={(name, shared) => updateMyTemplate(id, { name, ...(shared !== t.shared && { shared }) })} done={(name) => `模板「${name}」已保存`} remove={() => deleteMyTemplate(id)} />
}
