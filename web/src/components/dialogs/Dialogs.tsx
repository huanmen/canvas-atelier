import { Copy, ImagePlus, RotateCcw, Star, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { RATIO_SIZE } from '../../art'
import { timeAgo } from '../../lib/format'
import { reasonOf } from '../../lib/http'
import { removeWorks, restoreWorks, starWorks } from '../../store/library'
import { useStudio } from '../../store/studio'
import { closeDialog, deleteChannel, toast } from '../../store/ui'
import { Art } from '../ui/Art'
import { Dialog } from '../ui/Dialog'
import { SaveMenu } from '../ui/SaveMenu'
import { placeAsReference, timeLeft } from '../works/WorksDrawer'
import { ImageDialog } from './ImageDialog'
import { MembersDialog } from './MembersDialog'
import { EditTemplateDialog, SaveTemplateDialog } from './MyTemplateDialog'
import { PasswordDialog } from './PasswordDialog'
import { TemplateDialog } from './TemplateDialog'

function WorkDialog({ id }: { id: string }) {
  const work = useStudio((s) => s.shelf.items.find((w) => w.id === id) ?? s.spaces[s.userId].works.find((w) => w.id === id))
  if (!work) return null
  const [w, h] = RATIO_SIZE[work.ratio ?? '1:1']
  return (
    <Dialog title={work.title} onClose={closeDialog} width={Math.min(1040, 380 + (620 * w) / h)} bare>
      <div className="flex min-h-0 overflow-y-auto max-md:flex-col">
        <div className="flex flex-1 items-center justify-center bg-sunken p-6">
          <Art source={{ kind: 'remote', url: work.url }} alt={work.title} className="max-h-[min(620px,76dvh)] max-w-full rounded-[3px] shadow-float" />
        </div>
        <div className="flex w-[300px] shrink-0 flex-col p-6 pt-14 max-md:w-full max-md:pt-6">
          <h2 className="text-lg font-semibold leading-snug">{work.title}</h2>
          <p className="mt-1 text-xs text-ink-3">{work.expiresAt === null ? [work.look, work.ratio, timeAgo(work.createdAt)].filter(Boolean).join('，') : timeLeft(work.expiresAt)}</p>
          <p className="mt-4 whitespace-pre-wrap break-words leading-relaxed text-ink-2">{work.prompt}</p>
          {work.expiresAt !== null ? <button className="btn-primary mt-auto w-full" onClick={() => (closeDialog(), void restoreWorks([id]))}><RotateCcw size={15} />恢复</button> : <div className="mt-auto space-y-2 pt-6">
            <SaveMenu up url={work.url} name={work.title} className="btn-primary w-full" label="下载图片">下载图片</SaveMenu>
            <button className="btn w-full" onClick={() => (closeDialog(), placeAsReference(work))}><ImagePlus size={15} />放入画布作参考图</button>
            <button className="btn w-full" onClick={() => navigator.clipboard.writeText(work.prompt).then(() => (closeDialog(), toast('已复制画面描述')), () => (closeDialog(), toast('浏览器不让复制，请手动选中文字')))}><Copy size={15} />复制画面描述</button>
            <div className="flex gap-2">
              <button className="btn flex-1" aria-pressed={work.starred} onClick={() => void starWorks([id], !work.starred)}><Star size={15} className={work.starred ? 'text-wake' : ''} fill={work.starred ? 'currentColor' : 'none'} />{work.starred ? '已收藏' : '收藏'}</button>
              <button className="btn flex-1 !text-danger" onClick={() => (closeDialog(), void removeWorks([id]))}><Trash2 size={15} />删除</button>
            </div>
          </div>}
        </div>
      </div>
    </Dialog>
  )
}

function DeleteChannelDialog({ id }: { id: string }) {
  const channel = useStudio((s) => s.spaces[s.userId].channels.find((c) => c.id === id))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!channel) return null
  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      await deleteChannel(id)
      closeDialog()
      toast(`已删除「${channel.name}」`)
    } catch (err) {
      setError(reasonOf(err))
      setBusy(false)
    }
  }
  return (
    <Dialog title="删除接口" onClose={closeDialog} width={420} bare>
      <div className="p-6">
        <h2 className="mb-3 text-lg font-semibold leading-snug">删除接口</h2>
        <p className="leading-relaxed text-ink-2">「{channel.name}」和保存在服务器上的密钥会一起删掉，不能撤销。{channel.scope === 'public' ? '所有人都会用不了它的模型。' : '以后要用得重新填写。'}</p>
        {error && <p role="alert" className="mt-3 text-danger">没有删除成功：{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button autoFocus onClick={closeDialog} className="btn">先不删</button>
          <button disabled={busy} onClick={() => void remove()} className="btn !border-transparent !bg-seal !text-white disabled:opacity-60">删除接口</button>
        </div>
      </div>
    </Dialog>
  )
}

export function Dialogs() {
  const d = useStudio((s) => s.dialog)
  if (!d) return null
  switch (d.kind) {
    case 'work': return <WorkDialog key={d.id} id={d.id} />
    case 'template': return <TemplateDialog key={d.id} id={d.id} />
    case 'delete-channel': return <DeleteChannelDialog key={d.id} id={d.id} />
    case 'image': return <ImageDialog key={d.picture.url} picture={d.picture} info={d.info} />
    case 'members': return <MembersDialog />
    case 'password': return <PasswordDialog />
    case 'save-template': return <SaveTemplateDialog key={d.nodeId} nodeId={d.nodeId} />
    case 'edit-template': return <EditTemplateDialog key={d.id} id={d.id} />
  }
}
