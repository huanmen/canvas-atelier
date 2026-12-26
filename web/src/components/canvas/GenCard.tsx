import { BookmarkPlus, Cpu, ImagePlus, Languages, Link2, LoaderCircle, RefreshCw, Repeat2, Sparkles, Undo2, WandSparkles, X } from 'lucide-react'
import { memo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { isMine, loadTexts, lookOf } from '../../content/library'
import { canResize, followsImage, MODE_NAME, modesOf, needsImage } from '../../content/sharedModels'
import { FIRST_RUN, TOOLS } from '../../content/tools'
import { REF_SLOT } from '../../content/workflows'
import { cx } from '../../lib/format'
import { downText, isActive } from '../../lib/gpu'
import { reasonOf } from '../../lib/http'
import { labelOf, refsIn } from '../../lib/refs'
import { addRefFor, drawWithRef, onlyWords, patchNode, showNode, unlink, writePrompt } from '../../store/canvas'
import { polishNode, undoPolish } from '../../store/assistant'
import { cancelJobs, canLoop, generate, jobsOf, linkedRefs, mentioned, resultToRef, usedRefs } from '../../store/jobs'
import { activeCanvas, useStudio } from '../../store/studio'
import { openDialog, toast } from '../../store/ui'
import type { GenMode, GenNode, Job, Ratio } from '../../types'
import { GenMark } from '../ui/GenMark'
import { SaveMenu } from '../ui/SaveMenu'
import { Segmented } from '../ui/Segmented'
import { GpuLocked, ModelParams, ModelPicker, PolishModel, PresetPicker, RatioPicker, StylePicker } from './GenPickers'
import { Compare, Failure, Preview } from './GenPreview'
import { NodeShell } from './NodeShell'
import { PromptEditor } from './PromptEditor'

/** 连进来的卡片。参考图有没有在描述里 @ 到，一眼看得出；没 @ 的点一下就加上 */
function LinkedInputs({ node }: { node: GenNode }) {
  const doc = useStudio(activeCanvas)
  const links = doc.edges.filter((e) => e.to === node.id).flatMap((e) => {
    const from = doc.nodes.find((n) => n.id === e.from)
    return from ? [{ edge: e, from }] : []
  })
  const words = onlyWords(node)
  const add = words && node.flow && !links.some((l) => l.from.type === 'ref') && (
    <button onClick={() => addRefFor(node.id)} title="在左边放一张参考图卡，照着图来画" className="flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-ink-2 ring-1 ring-inset ring-line-strong hover:text-accent"><ImagePlus size={12} />加参考图</button>
  )
  if (!links.length) return add ? <div className="mb-2">{add}</div> : null
  const used = mentioned(doc, node)
  const picks = !node.tool
  const weighs = picks && !needsImage(node.mode)
  return (
    <div role="group" aria-label="连着的卡片" className="mb-2 flex flex-wrap gap-1.5">
      {links.map(({ edge, from }) => {
        const name = from.type === 'text' ? from.title : from.type === 'ref' ? from.name : lookOf(from).name
        const off = picks && from.type === 'ref' && (words || !used.has(from.id))
        return (
          <span key={edge.id} className={cx('flex max-w-full items-center gap-1 rounded-md py-0.5 pl-2 pr-0.5 text-xs', off ? 'text-ink-2 ring-1 ring-inset ring-line-strong' : 'bg-accent-soft text-accent')}>
            <Link2 size={12} className="shrink-0" />
            {off
              ? <button onClick={() => (words ? drawWithRef(node.id, from.id) : patchNode(node.id, { prompt: `@${labelOf(name)} ${node.prompt.trimStart()}` }))} title="还没有用上。点一下在描述里 @ 它" aria-label={`在描述里 @${name}`} className="max-w-[190px] truncate hover:text-accent">{name}，{words ? '点一下照着它画' : '点一下 @ 它'}</button>
              : <span className="max-w-[150px] truncate">{from.type === 'ref' && weighs ? `${name} ${from.weight}%` : name}</span>}
            <button onClick={() => unlink(edge.id)} aria-label={`断开${name}`} title="断开" className="rounded p-1 hover:bg-accent/15">
              <X size={11} />
            </button>
          </span>
        )
      })}
      {add}
    </div>
  )
}

const flat = (s: string) => s.replace(/\s+/g, ' ').trim()

/** 把模板的描述在中英文之间换。两种文字都是导入时备好的，不调用翻译模型 */
function Translate({ node }: { node: GenNode }) {
  const [asking, setAsking] = useState(false)
  const id = node.gallery!.id
  const chinese = (node.prompt.replace(/@\S+/g, '').match(/[\u4e00-\u9fff]/g)?.length ?? 0) > node.prompt.length * 0.15
  const target = chinese ? '英文' : '中文'
  const swap = async (sure: boolean) => {
    try {
      const { zh, en } = await loadTexts(id)
      const doc = activeCanvas(useStudio.getState())
      const now = doc.nodes.find((n) => n.id === node.id)
      if (now?.type !== 'gen') return
      const from = new Set(doc.edges.filter((e) => e.to === node.id).map((e) => e.from))
      const ref = refsIn(doc).find((r) => from.has(r.id))
      const fill = (t: string) => t.replace(REF_SLOT, ref ? `@${labelOf(ref.name)}` : '').trim()
      const next = fill(chinese ? en : zh)
      const intact = [zh, en].some((t) => flat(fill(t)) === flat(now.prompt))
      if (!intact && !sure && now.prompt.trim()) return setAsking(true)
      setAsking(false)
      if (intact) patchNode(node.id, { prompt: next })
      else writePrompt(node.id, next, `已换回模板的${target}描述`, now.useLinkedText)
    } catch (err) {
      toast(`译文没有读到：${reasonOf(err)}`)
    }
  }
  return (
    <>
      <button onClick={() => void swap(false)} title={`把描述换成${target}`} className="flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-accent hover:bg-accent-soft">
        <Languages size={13} />
        换成{target}
      </button>
      {asking && (
        <div role="alert" className="order-last mb-2 w-full rounded-lg border border-line bg-sunken p-2 text-xs text-ink-2">
          <p>你改过这段描述。换成{target}会用模板原来的描述，改动不会保留。</p>
          <div className="mt-1.5 flex gap-1.5">
            <button onClick={() => void swap(true)} className="btn h-7 !px-2 text-xs">换回模板描述</button>
            <button onClick={() => setAsking(false)} className="btn-quiet h-7 !px-2 text-xs">保留我的</button>
          </div>
        </div>
      )}
    </>
  )
}

function PromptBox({ node, locked }: { node: GenNode; locked: boolean }) {
  const doc = useStudio(activeCanvas)
  const refs = linkedRefs(doc, node.id)
  const [polishing, setPolishing] = useState(false)
  const quiet = 'flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-accent hover:bg-accent-soft disabled:opacity-50'
  return (
    <div>
      <div className="mb-1.5 flex min-h-7 flex-wrap items-center">
        <span className="mr-auto text-xs font-semibold text-ink-2">画面描述</span>
        {node.gallery && !isMine(node.gallery.id) && <Translate node={node} />}
        {node.polishedFrom !== undefined && !polishing && (
          <button onClick={() => undoPolish(node)} title="换回润色之前的描述" className={quiet}><Undo2 size={13} />撤回润色</button>
        )}
        <button
          disabled={polishing}
          onClick={async () => {
            setPolishing(true)
            await polishNode(node.id)
            setPolishing(false)
          }}
          className={cx(quiet, '!pr-1')}
        >
          {polishing ? <LoaderCircle size={13} className="animate-spin" /> : <WandSparkles size={13} />}
          {polishing ? '润色中' : 'AI 润色'}
        </button>
        <PolishModel disabled={polishing} />
      </div>
      <LinkedInputs node={node} />
      <PromptEditor
        value={node.prompt}
        refs={refsIn(doc)}
        linked={refs}
        disabled={locked || polishing}
        label="画面描述"
        placeholder={node.mode === 'edit' && refs.length ? '输入 @ 选要改的图，再写改哪里，例如把衣服换成黑色' : refs.length ? '写要画什么。用到参考图时输入 @，再选那张图' : '想画什么，直接写大白话'}
        onChange={(prompt) => patchNode(node.id, { prompt })}
        onOpenRef={showNode}
      />
    </div>
  )
}

const COUNTS = [1, 2, 4] as const

/** 提交中和正在画的时候，整张卡只剩这一个能点 */
function Busy({ node, batch }: { node: GenNode; batch: Job[] }) {
  const [stopping, setStopping] = useState(false)
  const left = batch.filter(isActive)
  const running = left.find((j) => j.status === 'running')
  if (!left.length)
    return (
      <button disabled className="btn h-10 w-full !text-ink-2">
        <LoaderCircle size={15} className="animate-spin" />
        正在提交
      </button>
    )
  return (
    <button
      disabled={stopping}
      onClick={() => {
        setStopping(true)
        void cancelJobs(left.map((j) => j.id)).finally(() => setStopping(false))
      }}
      className="btn h-10 w-full tabular-nums"
    >
      {stopping ? <LoaderCircle size={15} className="animate-spin" /> : <X size={15} />}
      {stopping ? '正在取消' : left.length < batch.length ? `取消剩下 ${left.length} 张` : running ? `取消，${node.tool ? '已处理' : '已画到'} ${Math.round(running.progress * 100)}%` : '取消排队'}
    </button>
  )
}

function Actions({ node }: { node: GenNode }) {
  const down = useStudio((s) => (node.source === 'shared' ? downText(s.gpu) : ''))
  const draw = down ? <GpuLocked node={node} down={down} /> : (
    <div className="flex items-center gap-1.5">
      {!node.tool && (
        <Segmented
          label="一次出几张"
          value={String(node.count ?? 1)}
          onChange={(v) => patchNode(node.id, { count: v === '2' ? 2 : v === '4' ? 4 : undefined })}
          options={COUNTS.map((n) => ({ value: String(n), label: <span className="tabular-nums">{n} 张</span>, title: `一次出 ${n} 张，按 ${n} 张计数` }))}
        />
      )}
      <button onClick={() => void generate(node.id)} className={cx('btn-primary flex-1 !px-1.5', !node.result && 'h-10 text-sm')}>
        {node.result ? <RefreshCw size={14} /> : <Sparkles size={15} />}
        {node.result ? (node.tool ? '再做一次' : node.count ? `再画 ${node.count} 张` : '再画一张') : node.tool ? TOOLS[node.tool].run : '开始生成'}
      </button>
    </div>
  )
  if (!node.result) return draw
  const loop = canLoop(node)
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1.5">
        <SaveMenu up url={node.result.url} name={lookOf(node.result).name.replace(/[:：]\s*/g, ' ')} rootClassName="flex-1" className="btn w-full !px-1" label="下载图片">下载图片</SaveMenu>
        <button onClick={() => resultToRef(node.id)} title={loop ? '右边接出一张「输出结果」卡，再接回这张卡，当作一张新的参考图' : '右边接出一张「输出结果」卡，可以连到别的生图卡'} className="btn flex-1 !px-1">
          {loop ? <Repeat2 size={14} /> : <ImagePlus size={14} />}
          {loop ? '作为下次编辑' : '设为参考图'}
        </button>
        {/* 本来就是模板或固定工作流的，不用再存一遍 */}
        {!node.tool && (!node.flow || node.flow.base) && (
          <button onClick={() => openDialog({ kind: 'save-template', nodeId: node.id })} title="把这张卡的描述和设定存进「我的模板」" className="btn flex-1 !px-1">
            <BookmarkPlus size={14} />
            存为模板
          </button>
        )}
      </div>
      {draw}
    </div>
  )
}

/** 放大、抠图卡的设定 */
const ToolSettings = ({ node }: { node: GenNode }) => (
  <>
    <p className="text-xs text-ink-2">{TOOLS[node.tool!].about}</p>
    {node.tool === 'upscale' && (
      <Segmented<'2' | '4'> label="放大倍数" value={node.factor === 4 ? '4' : '2'} onChange={(v) => patchNode(node.id, { factor: v === '4' ? 4 : 2 })} options={[{ value: '2', label: '2 倍' }, { value: '4', label: '4 倍' }]} />
    )}
    <LinkedInputs node={node} />
    {!node.result && <p className="text-xs text-ink-3">{FIRST_RUN}</p>}
  </>
)

/** 画幅：版式固定的只写出比例；改图和照轮廓画的跟着参考图走 */
function Shape({ node }: { node: GenNode }) {
  const masked = useStudio((s) => node.mode === 'edit' && !!usedRefs(activeCanvas(s), node)[0]?.mask)
  if (node.flow?.lockRatio) return <p className="flex items-center justify-between text-xs text-ink-2">画幅<span className="font-semibold tabular-nums text-ink">{node.outRatio ?? node.ratio}</span></p>
  if (masked) return <p className="text-xs text-ink-2">参考图涂抹过，只改涂抹的地方。</p>
  if (node.source === 'shared' && node.mode === 'edit') return null
  if (node.source === 'shared' && followsImage(node.mode)) return <p className="text-xs text-ink-2">{node.mode === 'pose' ? '只借用参考图里人物的姿势，人和场景按描述重新画。' : '照着线稿或照片的轮廓画，颜色和材质按描述来。图上有的东西都要在描述里写到，没写的可能画不出来。'}</p>
  if (node.source === 'shared' && node.mode === 'i2i' && canResize(node)) return <RatioPicker<Ratio | 'same'> label="出图比例" same value={node.outRatio ?? 'same'} onChange={(v) => patchNode(node.id, { outRatio: v === 'same' ? undefined : v })} />
  return <RatioPicker<Ratio> label="画幅比例" value={node.ratio} onChange={(ratio) => patchNode(node.id, { ratio })} />
}

export const GenCard = memo(function GenCard({ node }: { node: GenNode }) {
  const last = useStudio(useShallow((s) => jobsOf(node, s.jobs)))
  const submitting = useStudio((s) => !!s.submits[node.id]?.busy)
  const active = last.some(isActive)
  const locked = submitting || active
  const before = node.result?.before ?? node.compareUrl
  const modes = modesOf(node)
  const free = !node.flow || node.flow.base
  const { name } = lookOf(node)
  return (
    <NodeShell node={node} label={`生图卡：${name}`} input locked={locked}>
      <fieldset disabled={locked} data-locked={locked || undefined} className="min-w-0">
        <div className="flex h-12 items-center justify-between gap-1 pl-4 pr-5 [&>*:first-child]:min-w-0 [&>*:last-child]:shrink-0">
          {node.tool || node.flow ? (
            <span data-testid="flow-name" title={node.flow ? `${node.flow.kind === 'flow' ? '工作流' : '模板'}：${name}` : name} className="flex items-center gap-2 text-[14px] font-semibold"><GenMark of={node} size={22} /><span className="truncate">{name}</span></span>
          ) : <StylePicker node={node} />}
          {node.tool ? <span className="flex items-center gap-1 text-xs text-ink-2"><Cpu size={13} />{TOOLS[node.tool].model}</span> : <ModelPicker node={node} />}
        </div>
        <Preview node={node} batch={active ? last : []} />
        <div className="space-y-3 p-3 pb-0">
          {node.tool ? <ToolSettings node={node} /> : (
            <>
              {!node.flow && modes.length > 1 && (
                <Segmented<GenMode>
                  label="作画方式"
                  value={node.mode ?? (modes.includes('redraw') ? 'redraw' : 't2i')}
                  onChange={(mode) => patchNode(node.id, { mode, modeLocked: true })}
                  options={modes.map((value) => ({ value, label: MODE_NAME[value] }))}
                />
              )}
              <Shape node={node} />
              {free && (node.mode === 'edit' || node.mode === 'i2i') && <PresetPicker node={node} />}
              <ModelParams node={node} />
              <PromptBox node={node} locked={locked} />
            </>
          )}
          {!locked && node.result && before && (node.tool || node.mode === 'edit') && <Compare before={before} after={node.result.url} />}
          {!locked && <Failure node={node} batch={last} />}
          {!locked && <div className="pb-3"><Actions node={node} /></div>}
        </div>
      </fieldset>
      {locked && <div className="p-3"><Busy node={node} batch={active ? last : []} /></div>}
    </NodeShell>
  )
})
