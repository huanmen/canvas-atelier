import { CircleAlert } from 'lucide-react'
import { useState } from 'react'
import { RATIO_SIZE } from '../../art'
import { lookOf } from '../../content/library'
import { sceneOf } from '../../content/scenes'
import { sharedModelOf } from '../../content/sharedModels'
import { TOOLS } from '../../content/tools'
import { viewOf } from '../../lib/files'
import { cx } from '../../lib/format'
import { downloadText, downText, isActive, isShared, leftText } from '../../lib/gpu'
import { addUpscale } from '../../store/canvas'
import { historyOf, imageOf, showResult, usedRefs, waitOf } from '../../store/jobs'
import { activeCanvas, useStudio, type Picture } from '../../store/studio'
import type { GenNode, GenResult, Job, Ratio } from '../../types'
import { Art } from '../ui/Art'
import { Mascot } from '../ui/Mascot'
import { PictureButton } from './ImageMenu'

/** 装裱区内，画作可用的最大宽高 */
const MAT_W = 300
const MAT_H = 296

function fitArt([w, h]: readonly [number, number]) {
  const k = Math.min(MAT_W / w, MAT_H / h)
  return { width: Math.round(w * k), height: Math.round(h * k) }
}

/** 任务进行中的说明与进度，和顶部状态胶囊读同一份数据 */
function JobProgress({ batch, floating }: { batch: Job[]; floating?: boolean }) {
  const gpu = useStudio((s) => s.gpu)
  const waits = useStudio((s) => s.waits)
  const problem = useStudio((s) => s.problems.jobs)
  const job = batch.find((j) => j.status === 'running') ?? batch.find(isActive)!
  const waiting = job.status === 'queued'
  const waking = waiting && isShared(job) && gpu?.kind === 'waking'
  const down = waiting && isShared(job) ? downText(gpu) : ''
  const wait = waitOf(job, waits)
  const download = wait?.download
  const left = leftText(batch.filter(isActive).map((j) => waitOf(j, waits)))
  const step = download ? downloadText(download) : waiting
    ? (down ? '等显卡' : waking ? '显卡准备' : wait?.ahead ? `排队，前面还有 ${wait.ahead} 个` : '排队')
    : job.progress >= 0.85 ? '保存' : job.progress < 0.4 ? '模型加载' : '生成'
  const value = download ? (download.total ? download.done / download.total : 0) : waking ? (gpu.progress ?? 0) : waiting ? Math.max(0.04, job.progress) : job.progress
  const tone = waking ? 'bg-wake' : waiting ? 'bg-queue' : 'bg-live'
  return (
    <div className={cx('rounded-lg border border-line bg-raised px-3 py-2', floating && 'absolute inset-x-3 bottom-3 shadow-card')} data-testid="job-progress" data-status={job.status}>
      <p className="flex items-center justify-between text-xs font-medium tabular-nums">
        {step}
        {batch.length > 1 && <span className="font-normal text-ink-3">第 {batch.indexOf(job) + 1} 张，共 {batch.length} 张</span>}
      </p>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-sunken">
        <div className={cx('h-full rounded-full transition-[width] duration-200', tone)} style={{ width: `${Math.max(3, value * 100)}%` }} />
      </div>
      {down && <p className="mt-1.5 text-xs text-ink-2">{down}。可以先取消，换成其他模型画。</p>}
      {left && <p className="mt-1.5 text-xs tabular-nums text-ink-3" data-testid="time-left">{left}</p>}
      {problem && <p className="mt-1.5 text-xs text-danger">进度没有读到，正在重试：{problem}</p>}
    </div>
  )
}

/** 图片菜单和信息里要显示的 */
function usePicture(result: GenResult | null): Picture | null {
  const job = useStudio((s) => s.jobs.find((j) => j.id === result?.jobId))
  const work = useStudio((s) => s.spaces[s.userId].works.find((w) => w.jobId === result?.jobId))
  if (!result) return null
  const model = result.tool ? TOOLS[result.tool].model : job && isShared(job) ? sharedModelOf(result.styleId).name : undefined
  return { url: result.url, name: (work?.title || lookOf(result).name).replace(/[:：]\s*/g, ' '), prompt: result.prompt, model, createdAt: work?.createdAt ?? job?.finishedAt ?? undefined }
}

/** batch 是正在画的这一批，没有在画时为空 */
export function Preview({ node, batch }: { node: GenNode; batch: Job[] }) {
  const busy = batch.length > 0
  // 一次出几张时，先画好的那张先看
  const keep = node.result && batch.some((j) => j.id === node.result!.jobId)
  const result = busy && !keep ? null : node.result
  const picture = usePicture(result)
  const from = useStudio((s) => (node.mode === 'edit' || (node.mode === 'i2i' && !node.outRatio) ? usedRefs(activeCanvas(s), node)[0]?.image : undefined))
  const same = from && 'width' in from && from.width && from.height ? ([from.width, from.height] as const) : undefined
  const chosen: Ratio = (node.mode === 'i2i' && node.outRatio) || node.ratio
  const size = fitArt(!result && same ? same : RATIO_SIZE[result?.ratio ?? batch[0]?.ratio ?? chosen])
  const [loaded, setLoaded] = useState('')
  const waiting = !result || loaded !== result.url

  return (
    <>
      <div className="relative mx-3 flex items-center justify-center overflow-hidden rounded-lg bg-sunken transition-[height] duration-300" style={{ height: Math.max(size.height, 168) + 24 }}>
        {waiting && <Mascot scene={sceneOf(node)} busy={busy || !!result} className={cx('absolute w-[190px] max-w-[70%]', busy && !result && '-translate-y-6')} />}
        {result && picture && (
          <PictureButton picture={picture} disabled={busy} onUpscale={node.tool || result.tool ? undefined : () => addUpscale(node.id)} className={cx('relative overflow-hidden rounded-[3px]', !waiting && 'shadow-card', !waiting && result.tool === 'cutout' && 'checker')} style={size}>
            <Art source={{ kind: 'remote', url: result.url }} alt={`${lookOf(result).name}作品`} onLoad={() => setLoaded(result.url)} className={cx('size-full object-contain transition-opacity duration-300', waiting && 'opacity-0')} />
          </PictureButton>
        )}
        {busy && !result && <JobProgress batch={batch} floating />}
      </div>
      {busy && result && <div className="mx-3 mt-2"><JobProgress batch={batch} /></div>}
      <History node={node} batch={batch} />
    </>
  )
}

/** 这张卡画过的几张，点一下换到上面看。还没画好的先占着位置 */
function History({ node, batch }: { node: GenNode; batch: Job[] }) {
  const all = historyOf(node)
  const pending = batch.filter(isActive)
  if (all.length + (batch.length > 1 ? pending.length : 0) < 2) return null
  return (
    <div role="group" aria-label="画过的图" data-scroll className="mx-3 mt-2 flex gap-1.5 overflow-x-auto p-0.5">
      {batch.length > 1 && pending.map((j) => <span key={j.id} aria-hidden className="size-12 shrink-0 animate-pulse rounded-md bg-hover" />)}
      {all.map((r, i) => {
        const on = r.jobId === node.result?.jobId
        return (
          <button key={r.jobId} onClick={() => showResult(node.id, r.jobId)} aria-pressed={on} aria-label={`看第 ${all.length - i} 张${r.tool ? `，${TOOLS[r.tool].name}` : ''}`} className={cx('relative size-12 shrink-0 overflow-hidden rounded-md', on ? 'ring-2 ring-accent' : 'ring-1 ring-line hover:ring-line-strong')}>
            <Art source={{ kind: 'remote', url: r.url }} thumb alt="" className="size-full object-cover" />
            {r.tool === 'upscale' && <span className="absolute inset-x-0 bottom-0 bg-raised/90 text-center text-[10px] leading-4 text-ink-2">放大</span>}
          </button>
        )
      })}
    </div>
  )
}

/** 最近一次没有画成的原因 */
export function Failure({ node, batch }: { node: GenNode; batch: Job[] }) {
  const submitError = useStudio((s) => s.submits[node.id]?.error)
  const works = useStudio((s) => s.spaces[s.userId].works)
  const failed = batch.filter((j) => j.status === 'failed')
  const lost = batch.some((j) => j.status === 'done' && !historyOf(node).some((r) => r.jobId === j.id) && !imageOf(j, works))
  const reason = submitError
    ? `没有提交成功：${submitError}`
    : failed.length ? `${batch.length > 1 ? `有 ${failed.length} 张` : ''}没有画成：${failed[0].error || '服务器没有说明原因'}` : lost ? '任务已经完成，但服务器没有返回图片' : ''
  if (!reason) return null
  return (
    <p role="alert" data-testid="gen-error" className="flex items-start gap-1.5 text-xs text-danger">
      <CircleAlert size={14} className="mt-px shrink-0" />
      <span className="min-w-0 break-words">{reason}</span>
    </p>
  )
}

/** 改图、放大、抠图的前后对比 */
export function Compare({ before, after }: { before: string; after: string }) {
  const [cut, setCut] = useState(50)
  const [show, setShow] = useState<'after' | 'before' | 'split'>('split')
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1 text-xs">
        <button onClick={() => setShow('before')} className="rounded px-2 py-1 hover:bg-hover">原图</button>
        <button onClick={() => setShow('after')} className="rounded px-2 py-1 hover:bg-hover">结果</button>
        <button onClick={() => setShow('split')} className="rounded px-2 py-1 hover:bg-hover">拖动对比</button>
      </div>
      <div className="relative h-28 overflow-hidden rounded-lg bg-sunken">
        <img src={viewOf(show === 'before' ? before : after)} alt="" className="size-full object-contain" />
        {show === 'split' && <img src={viewOf(before)} alt="" className="absolute inset-0 size-full object-contain" style={{ clipPath: `inset(0 ${100 - cut}% 0 0)` }} />}
      </div>
      {show === 'split' && <input aria-label="拖动对比原图和结果" type="range" min={0} max={100} value={cut} onChange={(e) => setCut(+e.target.value)} className="w-full" />}
    </div>
  )
}
