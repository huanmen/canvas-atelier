import { Check, CircleAlert, Copy, CornerDownLeft, LayoutPanelTop, RotateCw, Sparkles, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cx } from '../../lib/format'
import { addStoryboard, fillPrompt, focusNode } from '../../store/canvas'
import { lookOf } from '../../content/library'
import { TEMPLATE_MAP } from '../../content/templates'
import { canUndo, undoAgent } from '../../store/agent'
import { canRetry, retryReply } from '../../store/assistant'
import { generate } from '../../store/jobs'
import { loadSession } from '../../store/sessions'
import { activeCanvas, activeSession, useStudio } from '../../store/studio'
import { toast } from '../../store/ui'
import type { ChatMessage } from '../../types'
import { LoadProblem } from '../ui/LoadProblem'
import { TemplateCard } from '../ui/TemplateCard'
import { Composer, NODE_ICON } from './Composer'
import { SessionBar } from './SessionBar'

/** 复制，或填进选中的生图卡 */
function UseText({ text }: { text: string }) {
  return (
    <div className="mt-2 flex items-center justify-between">
      <button
        aria-label="复制"
        title="复制"
        onClick={() => navigator.clipboard.writeText(text).then(() => toast('已复制'), () => toast('浏览器不让复制，请手动选中文字'))}
        className="-ml-1.5 rounded-md p-1.5 text-ink-3 hover:bg-hover hover:text-ink"
      >
        <Copy size={14} />
      </button>
      <button onClick={() => fillPrompt(text)} className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-xs font-semibold text-on-accent hover:bg-accent-hover">
        <CornerDownLeft size={12} />
        一键填入选中生图卡
      </button>
    </div>
  )
}

/** 助手在画布上一步步做了什么 */
function Steps({ steps }: { steps: NonNullable<ChatMessage['steps']> }) {
  return (
    <ul data-testid="agent-steps" className="mb-2 space-y-1 border-l-2 border-line pl-3 text-xs text-ink-2">
      {steps.map((s, i) => (
        <li key={i} className="flex items-start gap-1.5">
          {s.ok ? <Check size={13} className="mt-0.5 shrink-0 text-live" /> : <CircleAlert size={13} className="mt-0.5 shrink-0 text-wake" />}
          <span className="min-w-0 break-words">{s.text}</span>
        </li>
      ))}
    </ul>
  )
}

/** 助手做完之后能点的：开始画它准备好的卡片，或者把改动全部撤回 */
function AgentActions({ m }: { m: ChatMessage }) {
  const nodes = useStudio((s) => activeCanvas(s).nodes)
  const [undone, setUndone] = useState(false)
  const ready = nodes.filter((n) => n.type === 'gen' && m.drawIds?.includes(n.id))
  const undo = !undone && canUndo(m.id)
  if (!ready.length && !undo) return null
  return (
    <div className="mt-2.5 flex flex-wrap gap-1.5">
      {ready.map((n) => n.type === 'gen' && (
        <button key={n.id} onClick={() => (focusNode(n.id), void generate(n.id))} className="btn-primary h-8 max-w-full !px-3"><Sparkles size={13} className="shrink-0" /><span className="truncate">开始画「{lookOf(n).name}」</span></button>
      ))}
      {undo && <button onClick={() => (undoAgent(m.id), setUndone(true))} className="btn h-8"><Undo2 size={13} />撤销这些改动</button>}
    </div>
  )
}

function Message({ m }: { m: ChatMessage }) {
  if (m.role === 'user') {
    return (
      <div className="anim-rise ml-10 flex w-fit flex-col items-end gap-1.5 self-end">
        {m.images && m.images.length > 0 && (
          <div className="flex gap-1.5">
            {m.images.map((src, i) => <img key={i} src={src} alt="对话附图" className="h-14 w-14 rounded-lg object-cover ring-1 ring-line" />)}
          </div>
        )}
        <p className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent-soft px-3.5 py-2">{m.text}</p>
        {m.references && m.references.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1">
            {m.references.map((r) => {
              const Icon = NODE_ICON[r.type]
              return (
                <button key={r.nodeId} onClick={() => focusNode(r.nodeId) || toast('这张卡片不在当前画布上')} title="在画布上找到它" className="flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-ink-3 hover:bg-hover hover:text-ink">
                  <Icon size={11} className="shrink-0" />
                  <span className="truncate">{r.label}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="anim-rise">
      {m.steps && m.steps.length > 0 && <Steps steps={m.steps} />}
      <p role={m.failed ? 'alert' : undefined} className={cx('min-h-5 whitespace-pre-wrap break-words leading-relaxed', m.failed && 'text-danger')}>
        {m.text || <span className="text-ink-3">{m.steps?.length ? '接着做' : '正在想'}</span>}
        {m.streaming && <span className="anim-breathe ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 rounded-sm bg-accent" />}
      </p>
      {m.failed && canRetry(m.id) && (
        <button onClick={() => retryReply(m.id)} className="btn mt-2 h-8">
          <RotateCw size={13} />
          再试一次
        </button>
      )}
      {/* 模型只回了一段话、没有拆成建议时，整段也能直接用 */}
      {!m.failed && !m.streaming && !m.templateIds && !m.steps?.length && m.suggestions.length === 0 && <UseText text={m.text} />}
      {!m.streaming && <AgentActions m={m} />}
      {m.suggestions.length > 0 && (
        <div className="mt-2.5 space-y-2">
          {m.suggestions.map((s) => (
            <article key={s.id} className="rounded-xl border border-line p-3 pb-2" data-testid="suggestion">
              <h3 className="text-xs font-semibold text-ink-2">{s.label}</h3>
              <p className="mt-1 leading-relaxed">{s.text}</p>
              <UseText text={s.text} />
            </article>
          ))}
          {m.storyboard && (
            <button onClick={() => addStoryboard(m.suggestions)} className="btn w-full">
              <LayoutPanelTop size={14} />
              {m.suggestions.length === 4 ? '一次铺成四张分镜卡' : `一次铺成 ${m.suggestions.length} 张分镜卡`}
            </button>
          )}
        </div>
      )}
      {m.templateIds && m.templateIds.length > 0 && (
        <div role="group" aria-label="筛选出的模板" className="mt-2.5 space-y-2">
          {m.templateIds.map((id) => {
            const t = TEMPLATE_MAP.get(id)
            return t && <TemplateCard key={id} t={t} />
          })}
        </div>
      )}
    </div>
  )
}

export function ChatTab() {
  const { id, messages, load, loadError } = useStudio(activeSession)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [messages])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SessionBar />
      <div ref={list} data-testid="messages" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
        <LoadProblem part="sessions" what="历史会话" />
        {load && (
          <div className="my-auto text-center text-ink-2">
            {load === 'failed' ? (
              <>
                <p role="alert" className="text-danger">这个会话没有读到：{loadError}</p>
                <button onClick={() => void loadSession(id)} className="btn mt-3 h-8">重试</button>
              </>
            ) : (
              <p role="status">正在读取会话</p>
            )}
          </div>
        )}
        {!load && messages.length === 0 && (
          <div data-testid="chat-empty" className="my-auto text-center">
            <p className="text-lg font-semibold leading-snug">说说你想画什么</p>
          </div>
        )}
        {messages.map((m) => <Message key={m.id} m={m} />)}
      </div>
      <Composer busy={!!load || messages.some((m) => m.streaming)} />
    </div>
  )
}
