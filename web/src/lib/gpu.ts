/** 显卡状态的文字说明。服务器没给的数字就不写，不替它编 */
import type { GpuState, Job, Wait } from '../types'

export const isActive = (j: Job) => j.status === 'queued' || j.status === 'running'
/** 共享显卡画的。来源可能是 shared，也可能带着模型，如 shared:zimage */
export const isShared = (j: Pick<Job, 'source'>) => j.source === 'shared' || j.source.startsWith('shared:')

/** 大约多久。只说到分钟，免得看起来很准 */
export const roughly = (sec: number) => (sec <= 10 ? '几秒' : sec < 50 ? '不到 1 分钟' : `约 ${Math.max(1, Math.round(sec / 60))} 分钟`)

/** 共享显卡为什么用不了；能用，或还没读到状态时是空的 */
export function downText(g: GpuState | null) {
  if (g?.kind !== 'unavailable') return ''
  return g.reason + (g.retryInSec === null ? '' : g.retryInSec < 15 ? '，正在再试' : `，${roughly(g.retryInSec)}后再试`)
}

export function gpuText(g: GpuState, readyInSec: number | null = null) {
  switch (g.kind) {
    case 'unavailable': return '显卡暂时用不了 · 其他模型照常'
    case 'sleeping': return 'GPU 休眠中 · 提交后自动唤醒'
    case 'waking': return `${g.stage || '正在唤醒显卡'}${readyInSec !== null ? `，还要${roughly(readyInSec)}` : g.progress === null ? '' : ` · ${Math.round(g.progress * 100)}%`}`
    case 'queued': return g.ahead === null ? '排队中' : g.ahead > 0 ? `排队中 · 前方 ${g.ahead} 个任务` : '排队中 · 马上开始'
    case 'generating': return `生成中${g.progress === null ? '' : ` · ${Math.round(g.progress * 100)}%`}${g.styleName ? `（${g.styleName}）` : ''}`
    case 'idle': return '运行中 · 没人用会自动关机'
  }
}

/** 这几张都画完还要多久。没有估计时为空 */
export function leftText(waits: (Wait | null)[]) {
  const known = waits.filter((w) => w !== null && w.etaSec !== null) as (Wait & { etaSec: number })[]
  if (!known.length) return ''
  const last = known.reduce((a, b) => (b.etaSec > a.etaSec ? b : a))
  return last.late ? '比平时慢一点，还在画' : `还要${roughly(last.etaSec)}`
}

export const downloadText = ({ done, total }: NonNullable<Wait['download']>) => `正在下载模型${total ? ` ${done.toFixed(1)}/${total.toFixed(1)} GB` : ''}`

/** 排队中的任务现在卡在哪一步 */
export function waitText(job: Job, gpu: GpuState | null, wait: Wait | null) {
  const down = isShared(job) && downText(gpu)
  if (down) return `等显卡：${down}`
  const left = leftText([wait])
  const and = left && `，${left}`
  if (isShared(job) && gpu?.kind === 'waking') {
    const pct = left || gpu.progress === null ? '' : ` · ${Math.round(gpu.progress * 100)}%`
    return `${gpu.stage || '正在唤醒显卡'}${pct}${and}`
  }
  const ahead = wait?.ahead ?? job.ahead ?? (isShared(job) && gpu?.kind === 'queued' ? gpu.ahead : null)
  return (ahead === null ? '排队中' : ahead > 0 ? `排队中，前面还有 ${ahead} 个` : '马上开始') + and
}
