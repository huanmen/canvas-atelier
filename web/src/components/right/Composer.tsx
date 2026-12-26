import { ArrowUp, AtSign, Image as ImageIcon, ImagePlus, Sparkles, Type, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toDataUrl } from '../../lib/files'
import { cx } from '../../lib/format'
import { findMentions, NODE_KIND, nodeOptions, type NodeOption } from '../../lib/refs'
import { QUICK_ACTIONS } from '../../lib/assistant'
import { currentChatModel, enabledModels } from '../../lib/models'
import { lookOf } from '../../content/library'
import { TEMPLATES, type PromptTemplate } from '../../content/templates'
import { focusNode, targetGen } from '../../store/canvas'
import { sendChat, sendDraft } from '../../store/assistant'
import { activeCanvas, useStudio } from '../../store/studio'
import { openSettings, patchDraft, saveChatPrefs, toast } from '../../store/ui'
import type { CanvasNode, ReasoningEffort } from '../../types'
import { CapIcons } from '../ui/CapIcons'
import { MenuOption, ModelList, Picker } from '../ui/Picker'
import { GenMark } from '../ui/GenMark'
import { TemplateMenu } from '../ui/TemplateMenu'

const EFFORTS: { value: ReasoningEffort; label: string }[] = [
  { value: 'off', label: '关闭思考' },
  { value: 'low', label: '思考 · 低' },
  { value: 'medium', label: '思考 · 中' },
  { value: 'high', label: '思考 · 高' },
]
export const NODE_ICON: Record<CanvasNode['type'], typeof Type> = { text: Type, ref: ImageIcon, gen: Sparkles }
const CHIP = 'rounded-full border border-line px-2.5 py-1 text-xs text-ink-2 transition-colors hover:border-line-strong hover:text-ink'
const MAX_IMAGES = 4
const MAX_HEIGHT = 200

function Pickers() {
  const channels = useStudio((s) => s.spaces[s.userId].channels)
  const key = useStudio((s) => s.spaces[s.userId].chatModelKey)
  const effort = useStudio((s) => s.spaces[s.userId].reasoningEffort)
  const models = enabledModels(channels, 'chat')
  const current = currentChatModel(channels, key)
  return (
    <div data-testid="pickers" className="mb-2 flex gap-1.5">
      <Picker label="对话模型" value={current?.label ?? '去勾选对话模型'} after={current && <CapIcons model={current.model} />} rootClassName="min-w-0 flex-1" className="w-[307px] max-w-[calc(100vw-24px)]">
        {(close) =>
          models.length ? (
            <ModelList
              caps
              models={models}
              current={current?.key}
              onPick={(chatModelKey) => {
                saveChatPrefs({ chatModelKey })
                close()
              }}
            />
          ) : (
            <MenuOption onClick={() => (close(), openSettings('chat'))}>去设置里勾选对话模型</MenuOption>
          )
        }
      </Picker>
      <Picker label="思考强度" value={EFFORTS.find((e) => e.value === effort)!.label} align="right" rootClassName="w-[88px] shrink-0" className="w-28">
        {(close) =>
          EFFORTS.map((e) => (
            <MenuOption
              key={e.value}
              selected={e.value === effort}
              onClick={() => {
                saveChatPrefs({ reasoningEffort: e.value })
                close()
              }}
            >
              {e.label}
            </MenuOption>
          ))
        }
      </Picker>
    </div>
  )
}

export function Composer({ busy }: { busy: boolean }) {
  const userId = useStudio((s) => s.userId)
  const { text, images, mentions } = useStudio((s) => s.drafts[s.userId])
  const nodes = useStudio((s) => activeCanvas(s).nodes)
  const target = useStudio(() => targetGen())
  const area = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  /** 改完文字后光标要放到的位置 */
  const nextCaret = useRef<number | null>(null)
  const [caret, setCaret] = useState(0)
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState(0)
  /** 按 Esc 关掉的是哪一个 @ */
  const [dismissed, setDismissed] = useState<number | null>(null)

  const options = useMemo(() => nodeOptions({ nodes }), [nodes])
  const referenced = useMemo(() => {
    const type = new Map(options.map((o) => [o.nodeId, o.type]))
    return findMentions(text, mentions, options).mentions.map((m) => ({ ...m, type: type.get(m.nodeId) }))
  }, [text, mentions, options])

  // 光标前正在输入的 @ 片段
  const typed = /@([^\s@]*)$/.exec(text.slice(0, caret))
  const query = typed?.[1].toLowerCase() ?? ''
  const matches = typed ? options.filter((o) => o.label.toLowerCase().includes(query)) : []
  const listing = focused && !!typed && dismissed !== typed.index && (matches.length > 0 || (!options.length && !query))
  const activeAt = Math.min(active, matches.length - 1)
  const ready = (!!text.trim() || images.length > 0) && !busy

  useLayoutEffect(() => {
    const el = area.current!
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
    if (nextCaret.current === null) return
    el.focus()
    el.setSelectionRange(nextCaret.current, nextCaret.current)
    setCaret(nextCaret.current)
    nextCaret.current = null
  }, [text])

  const write = (next: string, at: number, picked?: NodeOption) => {
    nextCaret.current = at
    patchDraft((d) => ({ text: next, mentions: picked ? [...d.mentions.filter((m) => m.label !== picked.label), { nodeId: picked.nodeId, label: picked.label }] : d.mentions }))
  }
  const pick = (o: NodeOption) => {
    if (!typed) return
    const before = `${text.slice(0, typed.index)}@${o.label} `
    setActive(0)
    write(before + text.slice(caret).replace(/^ /, ''), before.length, o)
  }
  const startMention = () => {
    const at = area.current?.selectionStart ?? text.length
    setDismissed(null)
    setActive(0)
    write(`${text.slice(0, at)}@${text.slice(at)}`, at + 1)
  }
  /** 对话框里只有上一个模板的原文时直接换掉，否则接在已写内容后面 */
  const fillTemplate = (t: PromptTemplate) => {
    const keep = text.trim() && !TEMPLATES.some((x) => x.body === text) ? `${text.trimEnd()}\n\n` : ''
    if (keep + t.body === text) return area.current?.focus()
    write(keep + t.body, (keep + t.body).length)
  }
  const addFiles = (list: Iterable<File>) => {
    for (const f of [...list].filter((x) => x.type.startsWith('image/')).slice(0, MAX_IMAGES - images.length))
      toDataUrl(f).then((src) => patchDraft((d) => ({ images: d.images.length < MAX_IMAGES ? [...d.images, src] : d.images }), userId), (err: Error) => toast(err.message))
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (listing) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        return setDismissed(typed!.index)
      }
      if (matches.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault()
        return setActive((activeAt + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
      }
      if (matches.length && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
        e.preventDefault()
        return pick(matches[activeAt])
      }
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    if (ready) sendDraft()
  }

  return (
    <div className="border-t border-line p-3">
      <div className="mb-2.5 flex flex-wrap gap-1.5">
        {QUICK_ACTIONS.map((a) => (
          <button key={a.intent} disabled={busy} onClick={() => sendChat({ text: a.label, ask: a.ask, intent: a.intent })} className={cx(CHIP, 'disabled:opacity-50')}>
            {a.label}
          </button>
        ))}
      </div>

      <Pickers />

      <div
        data-testid="composer"
        className="relative rounded-xl border border-line bg-sunken focus-within:border-accent"
        onPaste={(e) => {
          const files = [...e.clipboardData.files]
          if (!files.some((f) => f.type.startsWith('image/'))) return
          e.preventDefault()
          addFiles(files)
        }}
      >
        {listing && (
          <div id="mention-list" role="listbox" aria-label="引用画布卡片" className="absolute inset-x-0 bottom-full z-50 mb-2 max-h-[min(300px,45dvh)] overflow-y-auto rounded-xl border border-line bg-raised p-1.5 shadow-float">
            {!matches.length && <p className="px-2.5 py-2 text-ink-2">这张画布上还没有可以引用的卡片</p>}
            {matches.map((o, i) => {
              const Icon = NODE_ICON[o.type]
              return (
                <div
                  key={o.nodeId}
                  id={`mention-${i}`}
                  role="option"
                  aria-selected={i === activeAt}
                  ref={(el) => {
                    if (el && i === activeAt) el.scrollIntoView({ block: 'nearest' })
                  }}
                  onPointerDown={(e) => e.preventDefault()}
                  onPointerMove={() => i !== activeAt && setActive(i)}
                  onClick={() => pick(o)}
                  className={cx('flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5', i === activeAt && 'bg-hover')}
                >
                  <Icon size={14} aria-label={NODE_KIND[o.type]} className="shrink-0 text-ink-3" />
                  <span className="max-w-[60%] shrink-0 truncate font-medium">{o.label}</span>
                  <span className="min-w-0 flex-1 truncate text-right text-xs text-ink-3">{o.hint}</span>
                </div>
              )
            })}
          </div>
        )}

        {images.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {images.map((src, i) => (
              <span key={i} className="relative">
                <img src={src} alt="待发送图片" className="size-12 rounded-md object-cover ring-1 ring-line" />
                <button aria-label="移除图片" onClick={() => patchDraft((d) => ({ images: d.images.filter((_, x) => x !== i) }))} className="absolute -right-1.5 -top-1.5 rounded-full bg-raised p-0.5 shadow-card">
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        {referenced.length > 0 && (
          <div aria-label="会一起发送的卡片" role="group" className="flex flex-wrap gap-1 px-2.5 pt-2.5">
            {referenced.map((r) => {
              const Icon = NODE_ICON[r.type ?? 'text']
              return (
                <span key={r.nodeId} className="flex max-w-full items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 text-xs text-accent">
                  <Icon size={11} className="shrink-0" />
                  <span className="truncate">{r.label}</span>
                </span>
              )
            })}
          </div>
        )}
        <textarea
          ref={area}
          value={text}
          onChange={(e) => {
            const { value, selectionStart } = e.target
            patchDraft(() => ({ text: value }))
            setCaret(selectionStart)
            setActive(0)
            if (dismissed !== null && value[dismissed] !== '@') setDismissed(null)
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
          rows={2}
          aria-label="对 AI 助手说"
          aria-autocomplete="list"
          aria-controls={listing ? 'mention-list' : undefined}
          aria-activedescendant={listing && matches.length ? `mention-${activeAt}` : undefined}
          placeholder="说说想法，输入 @ 引用画布上的卡片"
          className="block w-full resize-none overflow-y-auto bg-transparent px-3 pt-2.5 outline-none"
        />
        <div className="flex items-center justify-between py-1.5 pl-2 pr-1.5">
          <div className="flex min-w-0 items-center">
            <input
              ref={file}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                addFiles(e.target.files ?? [])
                e.target.value = ''
              }}
            />
            <button onClick={() => file.current?.click()} aria-label="添加图片" title="添加图片" className="rounded-md p-1.5 text-ink-3 hover:bg-hover hover:text-ink">
              <ImagePlus size={15} />
            </button>
            <button onPointerDown={(e) => e.preventDefault()} onClick={startMention} aria-label="引用画布卡片" title="引用画布卡片" className="mr-1 rounded-md p-1.5 text-ink-3 hover:bg-hover hover:text-ink">
              <AtSign size={15} />
            </button>
            {target ? (
              <button onClick={() => focusNode(target.id)} title="在画布上找到它" className="flex min-w-0 items-center gap-1.5 text-xs text-ink-3 hover:text-ink">
                <span className="shrink-0">填入</span>
                <GenMark of={target} size={15} />
                <span className="truncate">{lookOf(target).name}</span>
              </button>
            ) : (
              <span className="text-xs text-ink-3">还没选中生图卡</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <TemplateMenu onPick={fillTemplate} />
            <button onClick={sendDraft} disabled={!ready} aria-label="发送" className={cx('flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors', ready ? 'bg-accent text-on-accent hover:bg-accent-hover' : 'bg-hover text-ink-3')}>
              <ArrowUp size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
