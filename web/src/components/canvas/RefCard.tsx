import { Image as ImageIcon, LoaderCircle, Paintbrush, Repeat2, Upload } from 'lucide-react'
import { memo, useRef, useState } from 'react'
import { cx } from '../../lib/format'
import { uploadFile, uploadingCards } from '../../lib/files'
import { reasonOf } from '../../lib/http'
import { needsImage } from '../../content/sharedModels'
import { onlyWords, addUpscale, patchNode, renameRef, saveMask } from '../../store/canvas'
import { activeCanvas, useStudio } from '../../store/studio'
import { toast } from '../../store/ui'
import type { GenNode, RefNode } from '../../types'
import { Art } from '../ui/Art'
import { Mascot } from '../ui/Mascot'
import { PictureButton } from './ImageMenu'
import { MaskEditor } from './MaskEditor'
import { NodeShell } from './NodeShell'

/** 这张图连去的生图卡 */
const useTargets = (id: string) => {
  const doc = useStudio(activeCanvas)
  return doc.edges.filter((e) => e.from === id).flatMap((e) => doc.nodes.find((n): n is GenNode => n.id === e.to && n.type === 'gen') ?? [])
}

/** 只有改图用得上涂抹，没连到改图卡就不出现 */
function MaskButton({ node, url }: { node: RefNode; url: string }) {
  const [open, setOpen] = useState(false)
  const targets = useTargets(node.id)
  if (!targets.some((n) => n.mode === 'edit' && n.source === 'shared')) return null
  return (
    <>
      <button onClick={() => setOpen(true)} className="btn mt-2 h-8 w-full text-xs"><Paintbrush size={13} />{node.mask ? '已保存涂抹，点此修改' : '涂抹要改的地方'}</button>
      {open && <MaskEditor key={url} src={url} initialMask={node.mask} feather={node.feather ?? 0} onSave={(mask, feather) => void saveMask(node.id, mask, feather)} onClose={() => setOpen(false)} />}
    </>
  )
}

/** 参考强度只对按强度画的方式有用 */
function WeightSlider({ node }: { node: RefNode }) {
  const targets = useTargets(node.id)
  if (!targets.some((n) => !n.tool && !onlyWords(n) && !needsImage(n.mode))) return null
  return (
    <label className="mt-3 flex items-center gap-2.5 px-1 text-xs text-ink-2">
      参考权重
      <input type="range" min={0} max={100} value={node.weight} onChange={(e) => patchNode(node.id, { weight: +e.target.value })} className="slider min-w-0 flex-1" style={{ '--fill': `${node.weight}%` } as React.CSSProperties} />
      <span className="w-8 text-right font-semibold tabular-nums text-ink">{node.weight}%</span>
    </label>
  )
}

/** 名字直接点开就能改。写完再生效，描述里的引用会跟着换 */
function NameField({ node }: { node: RefNode }) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  return (
    <input
      value={draft ?? node.name}
      onFocus={() => (cancelled.current = false)}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
        cancelled.current = e.key === 'Escape'
        e.currentTarget.blur()
      }}
      onBlur={() => {
        if (draft !== null && !cancelled.current) renameRef(node.id, draft)
        setDraft(null)
      }}
      maxLength={20}
      aria-label="参考图名称"
      title="点一下改名"
      className="min-w-12 max-w-full rounded bg-transparent text-[14px] font-semibold outline-none [field-sizing:content] hover:bg-hover focus-visible:bg-sunken"
    />
  )
}

const FRAME = 'max-h-[220px] min-h-[80px] max-w-full rounded-[3px] object-contain shadow-card'

export const RefCard = memo(function RefCard({ node }: { node: RefNode }) {
  const file = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [uploading, setUploading] = useState(false)
  const targets = useTargets(node.id)
  /** 只拿去放大、抠图的，原图不压 */
  const full = targets.length > 0 && targets.every((n) => n.tool)

  const take = async (f?: File) => {
    if (!f || uploading) return
    // 上传途中可能切到别的画布，结果要写回原来那张
    const { userId } = useStudio.getState()
    const canvasId = activeCanvas(useStudio.getState()).id
    setUploading(true)
    uploadingCards.add(node.id)
    try {
      patchNode(node.id, { image: await uploadFile(f, full) }, userId, canvasId)
    } catch (err) {
      toast(`图片没有传上去：${reasonOf(err)}`)
    } finally {
      uploadingCards.delete(node.id)
      setUploading(false)
    }
  }

  return (
    <NodeShell node={node} label={`参考图卡：${node.name}`} input>
      <div
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.stopPropagation()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          e.stopPropagation()
          setOver(false)
          void take(e.dataTransfer.files[0])
        }}
      >
        <div className="flex h-12 items-center gap-2 pl-4 pr-5">
          {node.output ? <Repeat2 size={15} className="shrink-0 text-accent" /> : <ImageIcon size={15} className="shrink-0 text-ink-3" />}
          <div className="flex min-w-0 flex-1"><NameField node={node} /></div>
          {node.image && (
            <button disabled={uploading} onClick={() => file.current?.click()} className="shrink-0 rounded-md px-1.5 py-1 text-xs text-ink-2 hover:bg-hover hover:text-ink">
              {uploading ? '正在上传' : '换图'}
            </button>
          )}
        </div>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => (void take(e.target.files?.[0]), (e.target.value = ''))} />

        <div className="px-3 pb-3">
          {node.image ? (
            <div className={cx('flex items-center justify-center rounded-lg bg-sunken p-2', over && 'ring-2 ring-accent')}>
              {node.image.kind === 'remote' ? (
                <PictureButton picture={{ url: node.image.url, name: node.name }} onUpscale={() => addUpscale(node.id)}><Art source={node.image} alt={node.name} className={FRAME} /></PictureButton>
              ) : <Art source={node.image} alt={node.name} className={FRAME} />}
            </div>
          ) : (
            <button disabled={uploading} onClick={() => file.current?.click()} title={node.output ? '前面的卡片画好后，成图会自动送到这里。也可以自己放一张' : '图片存在你的账号里，只有你能看到'} aria-label={uploading ? '正在上传' : '点击或拖入图片'} className={cx('flex h-36 w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-line-strong bg-sunken text-ink-2 transition-colors hover:border-accent hover:text-accent', over && '!border-accent !text-accent')}>
              {uploading ? <LoaderCircle size={20} className="animate-spin" /> : node.output ? <Mascot scene="draw" className="h-28" /> : <><Upload size={20} />点击或拖入图片</>}
            </button>
          )}
          {node.image?.kind === 'remote' && <MaskButton node={node} url={node.image.url} />}
          <WeightSlider node={node} />
        </div>
      </div>
    </NodeShell>
  )
})
