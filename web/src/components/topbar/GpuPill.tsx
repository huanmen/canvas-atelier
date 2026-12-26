import { ChevronDown, LoaderCircle, Power } from 'lucide-react'
import { useEffect, useState } from 'react'
import { cx } from '../../lib/format'
import { downText, gpuText, isShared, roughly } from '../../lib/gpu'
import { toggleNotify, wakeGpu } from '../../store/jobs'
import { useStudio } from '../../store/studio'
import type { GpuKind, GpuState, GpuTimes } from '../../types'
import { Popover } from '../ui/Popover'

/** unknown：还没读到，或者读取失败 */
type Kind = GpuKind | 'unknown'
const TONE: Record<Kind, { dot: string; soft: string; text: string }> = {
  unavailable: { dot: 'bg-danger', soft: 'bg-hover', text: 'text-ink' },
  sleeping: { dot: 'bg-sleep', soft: 'bg-sleep-soft', text: 'text-sleep' },
  waking: { dot: 'bg-wake', soft: 'bg-wake-soft', text: 'text-wake' },
  queued: { dot: 'bg-queue', soft: 'bg-queue-soft', text: 'text-queue' },
  generating: { dot: 'bg-live', soft: 'bg-live-soft', text: 'text-live' },
  idle: { dot: 'bg-live', soft: 'bg-live-soft', text: 'text-live' },
  unknown: { dot: 'bg-ink-3', soft: 'bg-hover', text: 'text-ink-2' },
}
const SHORT: Record<Kind, string> = { unavailable: '显卡用不了', sleeping: '休眠', waking: '唤醒中', queued: '排队', generating: '生成中', idle: '空闲', unknown: '未知' }

function explain(g: GpuState, mine: boolean, { readyInSec }: GpuTimes) {
  switch (g.kind) {
    case 'unavailable': return `${downText(g)}。现在只锁了共享显卡上的模型，公益模型和你自己的接口照常能画。已经在排队的任务会留着，显卡能用了接着画。`
    case 'sleeping': return `显卡现在关着，不消耗算力。点「开始生成」就会自动开机${readyInSec === null ? '' : `，开机要${roughly(readyInSec)}`}。`
    case 'waking': return `显卡正在开机${g.stage ? `，当前步骤：${g.stage}` : ''}。你可以先去做别的。`
    case 'queued': return '大家共用一张显卡，按提交顺序来。排队时可以随时取消。'
    case 'generating': return mine ? '正在画你的作品，进度和卡片上的一致。' : '其他成员正在用显卡，你现在提交会排在后面。'
    case 'idle': return '显卡开着，现在提交马上就能画。连续 20 分钟没有任务会自动关机，下次提交再开。'
  }
}

/** 提前开机。会花钱，所以写清楚代价 */
function WakeButton() {
  const waking = useStudio((s) => s.waking)
  return (
    <div className="mt-3">
      <button onClick={() => void wakeGpu()} disabled={!!waking} className="btn w-full">
        {waking ? <LoaderCircle size={14} className="animate-spin" /> : <Power size={14} />}
        {waking ? '正在开机' : '提前开机'}
      </button>
      <p className="mt-1.5 text-xs text-ink-3">先开好，提交后不用再等。开好后 20 分钟没人画图会自动关，这样空开一次大约用掉 1 个算力。</p>
    </div>
  )
}

function NotifySwitch() {
  const notify = useStudio((s) => s.notify)
  if (notify === 'none') return null
  const on = notify === 'on'
  return (
    <div className="mt-3 border-t border-line pt-3">
      <button role="switch" aria-checked={on} disabled={notify === 'blocked'} onClick={() => void toggleNotify()} className="flex w-full items-center justify-between gap-3 text-left font-medium disabled:text-ink-3">
        画好后弹出系统通知
        <span aria-hidden className={cx('relative h-[18px] w-8 shrink-0 rounded-full transition-colors', on ? 'bg-accent' : 'bg-line-strong')}>
          <span className={cx('absolute left-0.5 top-0.5 size-3.5 rounded-full bg-raised transition-transform', on && 'translate-x-3.5')} />
        </span>
      </button>
      {notify === 'blocked' && <p className="mt-1 text-xs text-ink-3">浏览器拦住了通知。点地址栏左边的图标，把「通知」改成允许，再刷新页面。</p>}
    </div>
  )
}

/** 服务器隔几秒才报一次，中间按秒往下减 */
function Countdown({ from, at }: { from: number; at: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const s = Math.max(0, Math.round(from - Math.max(0, now - at) / 1000))
  return <>{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</>
}

export function GpuPill() {
  const state = useStudio((s) => s.gpu)
  const at = useStudio((s) => s.gpuAt)
  const error = useStudio((s) => s.gpuError)
  const times = useStudio((s) => s.gpuTimes)
  const mine = useStudio((s) => s.jobs.some((j) => isShared(j) && j.status === 'running'))
  const kind: Kind = state?.kind ?? 'unknown'
  const tone = TONE[kind]
  const text = state ? gpuText(state, times.readyInSec) : error ? '显卡状态没有读到' : '正在读取显卡状态'
  const progress = state?.kind === 'generating' || state?.kind === 'waking' ? state.progress : null
  const pulsing = kind === 'waking' || kind === 'generating'

  return (
    <Popover
      label="GPU 状态详情"
      align="center"
      className="w-[340px] !p-0"
      trigger={({ open, toggle }) => (
        <button
          onClick={toggle}
          aria-expanded={open}
          data-testid="gpu-pill"
          data-state={kind}
          className="relative flex h-[34px] items-center gap-2.5 overflow-hidden rounded-full border border-line bg-raised pl-3.5 pr-3 text-[13px] font-medium transition-colors hover:border-line-strong"
        >
          <span className="relative flex size-2 items-center justify-center">
            {pulsing && <span className={cx('anim-breathe absolute size-4 rounded-full opacity-60', tone.soft)} />}
            <span className={cx('relative size-2 rounded-full', tone.dot, kind === 'waking' && 'anim-breathe')} />
          </span>
          <span className="whitespace-nowrap tabular-nums max-md:hidden">{text}</span>
          <span className="whitespace-nowrap md:hidden">{SHORT[kind]}</span>
          <ChevronDown size={13} className="text-ink-3" />
          {progress !== null && (
            <span className="absolute inset-x-0 bottom-0 h-[2.5px]">
              <span className={cx('block h-full transition-[width] duration-200', tone.dot)} style={{ width: `${progress * 100}%` }} />
            </span>
          )}
        </button>
      )}
    >
      {() => (
        <div className="p-4">
          <p className={cx('text-sm font-semibold tabular-nums', tone.text)}>{text}</p>
          <p className="mt-1.5 text-ink-2">{state ? explain(state, mine, times) : error ? `${error}。会自动重试。` : '稍等一下就好。'}</p>
          {progress !== null && (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-sunken">
              <div className={cx('h-full rounded-full transition-[width] duration-200', tone.dot)} style={{ width: `${progress * 100}%` }} />
            </div>
          )}
          {state?.kind === 'idle' && (times.offInSec ?? state.sleepInSec) !== null && (
            <p className="mt-3 flex items-baseline justify-between rounded-lg bg-sunken px-3 py-2 text-ink-2">
              {times.offInSec !== null ? '没人画图的话，关机还有' : '这次最长还能开'} <span className="text-lg font-semibold tabular-nums text-ink"><Countdown from={(times.offInSec ?? state.sleepInSec)!} at={at} /></span>
            </p>
          )}
          {(kind === 'sleeping' || (state?.kind === 'unavailable' && state.canWake)) && <WakeButton />}
          <NotifySwitch />
        </div>
      )}
    </Popover>
  )
}
