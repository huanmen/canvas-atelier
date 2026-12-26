import { useLayoutEffect, useRef, useState } from 'react'
import { cx } from '../../lib/format'
import { joinPrompt, labelOf, splitPrompt, type Piece } from '../../lib/refs'
import type { RefNode } from '../../types'

interface Props {
  value: string
  /** 画布上全部参考图：引用标记按它们识别 */
  refs: RefNode[]
  /** 已经连到这张卡、放了图的，@ 时可以选 */
  linked: RefNode[]
  label: string
  placeholder: string
  onChange: (text: string) => void
  /** 点了描述里的引用标记 */
  onOpenRef: (id: string) => void
  disabled?: boolean
}

interface Snap {
  text: string
  caret: number
}

// ---- 描述文字 ⇄ 编辑区内容 ----
// 存进画布的始终是带 @名字 的普通文字，标记只是它在编辑区里的样子

const isChip = (n: Node | null): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.ref

function piecesOf(root: Node): Piece[] {
  const out: Piece[] = []
  const add = (s: string) => {
    if (!s) return
    if (typeof out.at(-1) === 'string') out[out.length - 1] += s
    else out.push(s)
  }
  root.childNodes.forEach((n) => {
    if (n instanceof Text) add(n.data.replace(/\u00a0/g, ' '))
    else if (isChip(n)) out.push({ id: n.dataset.ref!, name: n.dataset.name! })
    // 末尾的换行只是占位，让光标在标记或换行后面也看得见
    else if (n.nodeName === 'BR') n !== root.lastChild && add('\n')
    else for (const p of piecesOf(n)) typeof p === 'string' ? add(p) : out.push(p)
  })
  return out
}

/** 当前选区两端各自前面的内容；选区不在编辑区里时为 null */
function selectionIn(root: HTMLElement) {
  const sel = getSelection()
  if (!sel?.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const upTo = (node: Node, offset: number) => {
    const r = document.createRange()
    r.selectNodeContents(root)
    r.setEnd(node, offset)
    return piecesOf(r.cloneContents())
  }
  return { range, before: upTo(range.startContainer, range.startOffset), through: upTo(range.endContainer, range.endOffset) }
}

function placeCaret(root: HTMLElement, at: number) {
  const range = document.createRange()
  range.selectNodeContents(root)
  range.collapse(true)
  let left = at
  for (const n of root.childNodes) {
    if (n instanceof Text) {
      if (left <= n.data.length) {
        range.setStart(n, left)
        break
      }
      left -= n.data.length
    } else if (isChip(n)) {
      if (left <= 0) break
      range.setStartAfter(n)
      left -= labelOf(n.dataset.name!).length + 1
      if (left <= 0 && !(n.nextSibling instanceof Text)) break
    }
  }
  range.collapse(true)
  const sel = getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}

function paint(root: HTMLElement, text: string, refs: RefNode[], linked: RefNode[]) {
  const ready = new Set(linked.map((r) => r.id))
  const nodes = splitPrompt(text, refs).map((p) => {
    if (typeof p === 'string') return document.createTextNode(p)
    const chip = document.createElement('span')
    chip.contentEditable = 'false'
    chip.dataset.ref = p.id
    chip.dataset.name = p.name
    chip.className = cx('ref-chip', !ready.has(p.id) && 'ref-chip-off')
    chip.title = ready.has(p.id) ? '点一下，在画布上选中这张参考图' : '这张参考图还没连到这张卡，或者还没放图片'
    chip.textContent = p.name
    return chip
  })
  root.replaceChildren(...nodes, document.createElement('br'))
}

/** 画面描述输入框。引用的参考图是一整块标记：能点、整块删，光标不会停在里面 */
export function PromptEditor({ value, refs, linked, label, placeholder, onChange, onOpenRef, disabled }: Props) {
  const root = useRef<HTMLDivElement>(null)
  /** 编辑区里现在显示的内容。和 value 不一致，说明是外面改的（润色、改名、撤销） */
  const shown = useRef<{ text: string | null; key: string }>({ text: null, key: '' })
  const composing = useRef(false)
  const history = useRef({ past: [] as Snap[], future: [] as Snap[], at: 0 })
  const caret = useRef(value.length)
  /** 光标前正在输入的 @ 片段 */
  const [typed, setTyped] = useState<{ at: number; query: string } | null>(null)
  const [active, setActive] = useState(0)
  /** 按 Esc 关掉的是哪一个 @ */
  const [dismissed, setDismissed] = useState<number | null>(null)

  const key = refs.map((r) => `${r.id}:${r.name}:${linked.includes(r)}`).join('|')
  const matches = typed ? linked.filter((r) => labelOf(r.name).toLowerCase().includes(typed.query)) : []
  const listing = !!typed && dismissed !== typed.at && matches.length > 0
  const activeAt = Math.min(active, matches.length - 1)

  useLayoutEffect(() => {
    const el = root.current!
    if (composing.current || (shown.current.text === value && shown.current.key === key)) return
    if (shown.current.text !== value) history.current = { past: [], future: [], at: 0 }
    paint(el, value, refs, linked)
    shown.current = { text: value, key }
    if (document.activeElement === el) placeCaret(el, Math.min(caret.current, value.length))
    // key 已经完整描述了 refs 和 linked
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, key])

  const text = () => shown.current.text ?? ''

  /** 光标动了：记下位置，看看是不是正在写 @ */
  const track = () => {
    const sel = selectionIn(root.current!)
    if (!sel) return
    const at = joinPrompt(sel.through, refs).length
    caret.current = at
    const tail = sel.through.at(-1)
    const hit = sel.range.collapsed && typeof tail === 'string' ? /@([^\s@]*)$/.exec(tail) : null
    const next = hit && { at: at - hit[0].length, query: hit[1].toLowerCase() }
    if (next?.at !== typed?.at || next?.query !== typed?.query) {
      setTyped(next)
      setActive(0)
    }
  }

  /** 改动前留一份，供撤销。连续打字合成一步 */
  const remember = (whole: boolean) => {
    const h = history.current
    const now = Date.now()
    if (whole || now - h.at > 700 || !h.past.length) h.past.push({ text: text(), caret: caret.current })
    if (h.past.length > 100) h.past.shift()
    h.at = whole ? 0 : now
    h.future = []
  }

  const show = (snap: Snap) => {
    const el = root.current!
    paint(el, snap.text, refs, linked)
    shown.current = { text: snap.text, key }
    placeCaret(el, snap.caret)
    track()
    onChange(snap.text)
  }
  const write = (next: string, at: number) => {
    remember(true)
    show({ text: next, caret: at })
  }
  const step = (back: boolean) => {
    const h = history.current
    const snap = (back ? h.past : h.future).pop()
    if (!snap) return
    ;(back ? h.future : h.past).push({ text: text(), caret: caret.current })
    h.at = 0
    show(snap)
  }

  /** 用一段文字替换选区 */
  const insert = (str: string) => {
    const sel = selectionIn(root.current!)
    if (!sel) return
    const start = joinPrompt(sel.before, refs).length
    write(text().slice(0, start) + str + text().slice(joinPrompt(sel.through, refs).length), start + str.length)
  }

  const pick = (ref: RefNode) => {
    if (!typed) return
    const before = `${text().slice(0, typed.at)}@${labelOf(ref.name)} `
    write(before + text().slice(caret.current).replace(/^ /, ''), before.length)
  }

  /** 光标紧挨着标记时，整块删掉 */
  const removeChip = (forward: boolean) => {
    const sel = selectionIn(root.current!)
    if (!sel?.range.collapsed) return false
    const pieces = piecesOf(root.current!)
    const at = joinPrompt(sel.before, refs).length
    let start = 0
    for (const [i, p] of pieces.entries()) {
      const end = joinPrompt(pieces.slice(0, i + 1), refs).length
      if (typeof p !== 'string' && at === (forward ? start : end)) {
        write(text().slice(0, start) + text().slice(end), start)
        return true
      }
      start = end
    }
    return false
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    if (mod && !e.altKey && (k === 'z' || k === 'y')) {
      e.preventDefault()
      return step(k === 'z' && !e.shiftKey)
    }
    if (listing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      return setActive((activeAt + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
    }
    if (listing && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault()
      return pick(matches[activeAt])
    }
    if (listing && e.key === 'Escape') return setDismissed(typed.at)
    if (e.key === 'Enter') {
      e.preventDefault()
      return insert('\n')
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && removeChip(e.key === 'Delete')) e.preventDefault()
  }

  const onInput = () => {
    remember(false)
    shown.current.text = joinPrompt(piecesOf(root.current!), refs)
    setDismissed(null)
    track()
    onChange(shown.current.text)
  }

  const onCopy = (e: React.ClipboardEvent) => {
    const sel = selectionIn(root.current!)
    if (!sel || sel.range.collapsed) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', text().slice(joinPrompt(sel.before, refs).length, joinPrompt(sel.through, refs).length))
    if (e.type === 'cut') insert('')
  }

  return (
    <div className="relative rounded-lg border border-line bg-sunken focus-within:border-accent">
      {listing && (
        <div id="ref-list" role="listbox" aria-label="选择要引用的参考图" className="absolute inset-x-0 bottom-full z-20 mb-1 max-h-48 overflow-y-auto rounded-lg border border-line bg-raised p-1 shadow-float">
          <p className="px-2 py-1 text-[11px] text-ink-3">用方向键选择，回车插入到当前光标位置</p>
          {matches.map((ref, i) => (
            <button
              key={ref.id}
              id={`ref-option-${i}`}
              type="button"
              role="option"
              aria-selected={i === activeAt}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(ref)}
              className={cx('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs', i === activeAt ? 'bg-accent-soft text-accent' : 'hover:bg-hover')}
            >
              <span className="min-w-0 flex-1 truncate">{ref.name}</span>
            </button>
          ))}
        </div>
      )}
      {!value && <span aria-hidden className="pointer-events-none absolute inset-x-3 top-2 leading-relaxed text-ink-3">{placeholder}</span>}
      <div
        ref={root}
        contentEditable={disabled ? false : 'plaintext-only'}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline
        aria-disabled={disabled}
        aria-label={label}
        aria-placeholder={placeholder}
        aria-controls={listing ? 'ref-list' : undefined}
        aria-activedescendant={listing ? `ref-option-${activeAt}` : undefined}
        data-scroll
        data-nodrag
        onInput={onInput}
        onKeyDown={onKeyDown}
        onKeyUp={track}
        onMouseUp={track}
        onCompositionStart={() => void (composing.current = true)}
        onCompositionEnd={() => {
          composing.current = false
          onInput()
        }}
        onCopy={onCopy}
        onCut={onCopy}
        onPaste={(e) => {
          e.preventDefault()
          insert(e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'))
        }}
        onMouseDown={(e) => {
          // 光标落到标记后面：接着按退格删的是标记，不会误删画布上的卡片
          const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-ref]')
          if (!chip) return
          e.preventDefault()
          root.current!.focus({ preventScroll: true })
          const range = document.createRange()
          range.setStartAfter(chip)
          getSelection()?.removeAllRanges()
          getSelection()?.addRange(range)
        }}
        onClick={(e) => {
          const id = (e.target as HTMLElement).closest<HTMLElement>('[data-ref]')?.dataset.ref
          if (id) onOpenRef(id)
        }}
        onBlur={() => {
          setTyped(null)
          // 手打的 @名字 离开输入框时也换成标记
          const el = root.current!
          if (splitPrompt(text(), refs).length !== piecesOf(el).length) paint(el, text(), refs, linked)
        }}
        className="max-h-[184px] min-h-[100px] w-full cursor-text overflow-y-auto whitespace-pre-wrap break-words px-3 py-2 leading-relaxed outline-none select-text aria-disabled:cursor-default aria-disabled:text-ink-2"
      />
    </div>
  )
}
