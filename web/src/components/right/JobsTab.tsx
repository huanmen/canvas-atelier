import { Crosshair } from 'lucide-react'
import { useMemo } from 'react'
import { cx, timeAgo } from '../../lib/format'
import { isActive, leftText, waitText } from '../../lib/gpu'
import { lookOf } from '../../content/library'
import { cancelJobs, imageOf, locateJob, waitOf } from '../../store/jobs'
import { useStudio } from '../../store/studio'
import type { Job, JobStatus } from '../../types'
import { Art } from '../ui/Art'
import { LoadProblem } from '../ui/LoadProblem'
import { SaveMenu } from '../ui/SaveMenu'
import { GenMark } from '../ui/GenMark'

const BADGE: Record<JobStatus, { label: string; cls: string }> = {
  queued: { label: '排队中', cls: 'bg-queue-soft text-queue' },
  running: { label: '生成中', cls: 'bg-live-soft text-live' },
  done: { label: '已完成', cls: 'bg-hover text-ink-2' },
  failed: { label: '没画成', cls: 'bg-hover text-danger' },
  cancelled: { label: '已取消', cls: 'bg-hover text-ink-3' },
}

function JobRow({ job }: { job: Job }) {
  const gpu = useStudio((s) => s.gpu)
  const wait = waitOf(job, useStudio((s) => s.waits))
  const { name } = lookOf(job)
  const badge = BADGE[job.status]
  const url = useStudio((s) => (job.status === 'done' ? imageOf(job, s.spaces[s.userId].works) : ''))
  return (
    <li className="flex gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-sunken" data-testid="job" data-status={job.status}>
      {url ? (
        <button onClick={() => locateJob(job)} aria-label="在画布上定位" className="size-14 shrink-0 overflow-hidden rounded-lg">
          <Art source={{ kind: 'remote', url }} thumb alt="" className="size-full object-cover" />
        </button>
      ) : (
        <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-sunken"><GenMark of={job} size={26} /></span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className={cx('shrink-0 rounded-md px-1.5 py-px text-xs font-semibold', badge.cls)}>{badge.label}</span>
          <span className="truncate text-xs text-ink-3">{name}，{timeAgo(job.finishedAt ?? job.createdAt)}</span>
        </div>
        <p className="mt-1 line-clamp-1" title={job.prompt}>{job.prompt}</p>
        {job.status === 'running' && (
          <div className="mt-1.5 flex items-center gap-2">
            <span className="h-1 flex-1 overflow-hidden rounded-full bg-hover"><span className="block h-full rounded-full bg-live transition-[width] duration-200" style={{ width: `${job.progress * 100}%` }} /></span>
            <span className="min-w-8 text-right text-xs tabular-nums text-ink-2">{leftText([wait]) || `${Math.round(job.progress * 100)}%`}</span>
            <button onClick={() => void cancelJobs([job.id])} className="rounded-md px-1.5 py-0.5 text-xs font-semibold text-ink-2 hover:bg-hover hover:text-danger">取消</button>
          </div>
        )}
        {job.status === 'queued' && (
          <div className="mt-1 flex items-center justify-between text-xs">
            <span className="text-ink-3">{waitText(job, gpu, wait)}</span>
            <button onClick={() => void cancelJobs([job.id])} className="rounded-md px-1.5 py-0.5 font-semibold text-ink-2 hover:bg-hover hover:text-danger">取消排队</button>
          </div>
        )}
        {job.status === 'failed' && <p className="mt-0.5 break-words text-xs text-danger">{job.error || '服务器没有说明原因'}</p>}
        {job.status === 'done' && (
          <div className="-ml-1.5 mt-0.5 flex text-xs text-ink-2">
            <button onClick={() => locateJob(job)} className="flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-hover hover:text-ink"><Crosshair size={12} />定位卡片</button>
            {url ? <SaveMenu align="right" url={url} name={name} label="下载图片" className="flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-hover hover:text-ink">下载</SaveMenu> : <span className="px-1.5 py-1 text-danger">没有返回图片</span>}
          </div>
        )}
      </div>
    </li>
  )
}

export function JobsTab() {
  const jobs = useStudio((s) => s.jobs)
  const failed = useStudio((s) => !!s.problems.jobs)
  const { active, past } = useMemo(() => ({ active: jobs.filter(isActive).reverse(), past: jobs.filter((j) => !isActive(j)).slice(0, 20) }), [jobs])
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
      <LoadProblem part="jobs" what="任务" className="mx-2 mb-3" />
      <h2 className="px-2 pb-1 text-xs font-semibold text-ink-2">进行中</h2>
      {active.length ? <ul>{active.map((j) => <JobRow key={j.id} job={j} />)}</ul> : !failed && <p className="px-2 pb-2 pt-1 text-ink-3">现在没有任务。在生图卡上点「开始生成」，进度会显示在这里。</p>}
      {past.length > 0 && (
        <>
          <h2 className="mt-3 px-2 pb-1 text-xs font-semibold text-ink-2">最近</h2>
          <ul>{past.map((j) => <JobRow key={j.id} job={j} />)}</ul>
        </>
      )}
    </div>
  )
}
