import { Info, ScanSearch } from 'lucide-react'
import { useEffect, useState } from 'react'
import { imageInfo, type ImageInfo } from '../../lib/api'
import { viewOf } from '../../lib/files'
import { cx, timeAgo } from '../../lib/format'
import { reasonOf } from '../../lib/http'
import type { Picture } from '../../store/studio'
import { closeDialog } from '../../store/ui'
import { Dialog } from '../ui/Dialog'
import { SaveMenu } from '../ui/SaveMenu'

const sizeOf = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
/** 约成好读的比例，约不成小整数就写小数 */
const shapeOf = (w: number, h: number) => {
  const d = gcd(w, h)
  return w / d <= 32 && h / d <= 32 ? `${w / d}:${h / d}` : `${(w / h).toFixed(2)}:1`
}

function Facts({ picture }: { picture: Picture }) {
  const [info, setInfo] = useState<ImageInfo | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    imageInfo(picture.url).then((v) => alive && setInfo(v), (err) => alive && setError(reasonOf(err)))
    return () => { alive = false }
  }, [picture.url])
  const rows: [string, string | undefined][] = [
    ['分辨率', info ? `${info.width} × ${info.height} 像素` : undefined],
    ['比例', info?.height ? shapeOf(info.width, info.height) : undefined],
    ['文件大小', info ? sizeOf(info.bytes) : undefined],
    ['格式', info?.format],
    ...(picture.model ? [['模型', picture.model] as [string, string]] : []),
    ...(picture.createdAt ? [['生成时间', `${new Date(picture.createdAt).toLocaleString('zh-CN', { hour12: false })}（${timeAgo(picture.createdAt)}）`] as [string, string]] : []),
  ]
  return (
    <>
      <dl data-testid="image-info" className="mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-3">{k}</dt>
            <dd className={cx('tabular-nums', !v && 'my-1 h-3.5 w-24 rounded bg-hover', !v && !error && 'animate-pulse')}>{v}</dd>
          </div>
        ))}
      </dl>
      {error && <p role="alert" className="mt-3 text-xs text-danger">图片信息没有读到：{error}</p>}
      {picture.prompt && <><h3 className="mt-5 text-ink-3">画面描述</h3><p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed">{picture.prompt}</p></>}
    </>
  )
}

/** 看大图；右边能展开图片信息 */
export function ImageDialog({ picture, info: first = false }: { picture: Picture; info?: boolean }) {
  const [info, setInfo] = useState(first)
  const [full, setFull] = useState(false)
  return (
    <Dialog title={picture.name} onClose={closeDialog} width={info ? 1180 : 960} bare>
      <div className="flex min-h-0 max-md:flex-col max-md:overflow-y-auto">
        <div className="checker flex min-w-0 flex-1 items-center justify-center overflow-hidden p-6">
          <img src={full ? picture.url : viewOf(picture.url)} alt={picture.name} className="max-h-[calc(100dvh-140px)] max-w-full rounded-[3px] object-contain shadow-float" />
        </div>
        {info && (
          <div className="w-[300px] shrink-0 overflow-y-auto border-l border-line p-6 pt-14 max-md:w-full max-md:border-l-0 max-md:pt-6">
            <h2 className="text-lg font-semibold leading-snug">{picture.name}</h2>
            <Facts picture={picture} />
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 border-t border-line px-4 py-2.5">
        <SaveMenu up url={picture.url} name={picture.name} className="btn">下载</SaveMenu>
        <button onClick={() => setInfo(!info)} aria-pressed={info} className={cx('btn', info && '!border-accent !text-accent')}><Info size={14} />图片信息</button>
        {!full && viewOf(picture.url) !== picture.url && <button onClick={() => setFull(true)} title="现在看的是压缩过的预览，原图要多等一会儿" className="btn-quiet h-9"><ScanSearch size={14} />看原图</button>}
      </div>
    </Dialog>
  )
}
