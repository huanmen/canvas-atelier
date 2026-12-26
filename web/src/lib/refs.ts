/** @ 引用：给卡片起不重复的短名，把文字里的 @短名 解析回卡片；参考图的命名规则也在这里 */
import { lookOf } from '../content/library'
import type { CanvasDoc, CanvasNode, RefNode } from '../types'

export interface Mention {
  nodeId: string
  label: string
}
export interface NodeOption extends Mention {
  type: CanvasNode['type']
  /** 列表里的补充信息，帮助分辨同类卡片 */
  hint: string
}

export const NODE_KIND: Record<CanvasNode['type'], string> = { text: '文本卡', ref: '参考图卡', gen: '生图卡' }

/** 引用标记以空白结束，名字里不能有空白和 @ */
export const labelOf = (name: string) => name.replace(/[\s@]+/g, '')

const baseName = (n: CanvasNode) => {
  const raw = n.type === 'text' ? n.title : n.type === 'ref' ? n.name : n.templateId || n.tool ? lookOf(n).name : `${lookOf(n).name}生图`
  return labelOf(raw) || NODE_KIND[n.type]
}
const hintOf = (n: CanvasNode) =>
  n.type === 'text' ? n.text.trim().replace(/\s+/g, ' ') || '还没有内容' : n.type === 'ref' ? (n.image ? `参考权重 ${n.weight}%` : '还没有图片') : n.result ? '已出图' : '还没出图'

export function nodeOptions(doc: Pick<CanvasDoc, 'nodes'>): NodeOption[] {
  const used = new Set<string>()
  return doc.nodes.map((n) => {
    const base = baseName(n)
    let label = base
    for (let i = 2; used.has(label); i++) label = `${base}-${i}`
    used.add(label)
    return { nodeId: n.id, label, type: n.type, hint: hintOf(n) }
  })
}

/**
 * 找出对话文字里的引用。picked 是用户从列表里选过的，优先级最高：
 * 选完之后卡片改名或换了画布，仍然指向当时那张。
 */
export function findMentions(text: string, picked: Mention[], options: Mention[]) {
  const byLabel = new Map<string, string>()
  for (const m of [...options, ...picked]) byLabel.set(m.label, m.nodeId)
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length)
  const mentions: Mention[] = []
  let plain = ''
  for (let i = 0; i < text.length; ) {
    const label = text[i] === '@' ? labels.find((l) => text.startsWith(l, i + 1)) : undefined
    if (!label) {
      plain += text[i++]
      continue
    }
    const nodeId = byLabel.get(label)!
    if (!mentions.some((m) => m.nodeId === nodeId)) mentions.push({ nodeId, label })
    // 句首的标记直接去掉；夹在句子里的换成「名字」，读起来才通顺
    if (/[^\s，。；、,.;:：!！?？]\s*$/.test(plain)) plain = `${plain.trimEnd()}「${label}」`
    i += label.length + 1
    if (text[i] === ' ') i++
  }
  return { mentions, plain: plain.replace(/[ \t]+/g, ' ').trim() }
}

// ---- 画面描述里的参考图引用 ----
type Named = Pick<RefNode, 'id' | 'name'>
/** 一段普通文字，或一处对参考图的引用 */
export type Piece = string | Named

export const refsIn = (doc: Pick<CanvasDoc, 'nodes'>) => doc.nodes.filter((n) => n.type === 'ref')

/** 名字 → 参考图。重名时算第一张；手打时带着空格的名字也认 */
function tokens(refs: Named[]) {
  const map = new Map<string, Named>()
  for (const r of refs) for (const t of [labelOf(r.name), r.name.trim()]) if (t && !map.has(t)) map.set(t, r)
  return map
}

/** 把描述拆成文字和引用。名字长的优先，「参考图 10」不会被当成「参考图 1」 */
export function splitPrompt(text: string, refs: Named[]): Piece[] {
  const map = tokens(refs)
  const names = [...map.keys()].sort((a, b) => b.length - a.length)
  const out: Piece[] = []
  let plain = ''
  for (let i = 0; i < text.length; ) {
    const name = text[i] === '@' ? names.find((t) => text.startsWith(t, i + 1)) : undefined
    if (!name) {
      plain += text[i++]
      continue
    }
    if (plain) out.push(plain)
    plain = ''
    out.push(map.get(name)!)
    i += name.length + 1
  }
  if (plain) out.push(plain)
  return out
}

/** splitPrompt 的反向。引用和后面的字连起来会被认成另一张图时，中间补一个空格 */
export function joinPrompt(pieces: Piece[], refs: Named[]) {
  const names = [...tokens(refs).keys()]
  return pieces
    .map((p, i) => {
      if (typeof p === 'string') return p
      const label = labelOf(p.name)
      const next = pieces[i + 1]
      const follow = label + (typeof next === 'string' ? next : '')
      return `@${label}${names.some((t) => t.length > label.length && follow.startsWith(t)) ? ' ' : ''}`
    })
    .join('')
}

// ---- 参考图的名字 ----
const NUMBERED = /^参考图(\d{1,3})$/

/** 下一个「参考图 N」。描述里还引用着的号码也跳过，免得旧引用指到新图上 */
export function nextRefName(nodes: CanvasNode[]) {
  const used = nodes.flatMap((n) => (n.type === 'ref' ? [labelOf(n.name)] : n.type === 'gen' ? (n.prompt.match(/参考图\d+/g) ?? []) : []))
  return `参考图 ${Math.max(0, ...used.map((l) => Number(NUMBERED.exec(l)?.[1] ?? 0))) + 1}`
}

/** 名字已经被别的参考图用了时，换一个不重复的 */
export function freeRefName(name: string, others: CanvasNode[]) {
  const used = new Set(others.flatMap((n) => (n.type === 'ref' ? [labelOf(n.name)] : [])))
  if (!used.has(labelOf(name))) return name
  if (NUMBERED.test(labelOf(name))) return nextRefName(others)
  let i = 2
  while (used.has(labelOf(`${name} ${i}`))) i++
  return `${name} ${i}`
}

/** 给参考图改名，画面描述里引用它的地方一起改 */
export function renameRefIn(doc: CanvasDoc, id: string, name: string): CanvasDoc {
  const before = refsIn(doc)
  const after = before.map((r) => (r.id === id ? { ...r, name } : r))
  return {
    ...doc,
    nodes: doc.nodes.map((n) => {
      if (n.id === id && n.type === 'ref') return { ...n, name }
      if (n.type !== 'gen') return n
      const pieces = splitPrompt(n.prompt, before)
      if (!pieces.some((p) => typeof p !== 'string' && p.id === id)) return n
      return { ...n, prompt: joinPrompt(pieces.map((p) => (typeof p !== 'string' && p.id === id ? { id, name } : p)), after) }
    }),
  }
}

/** 上传文件名那种一长串字母数字，看不出是哪张图 */
const looksLikeFile = (name: string) => /\d{6,}/.test(name) || (/^[\x21-\x7e]+$/.test(name) && (name.length >= 16 || (name.length >= 8 && /\d/.test(name))))

/** 整理旧画布：文件名换成「参考图 N」，重名的分开。用户自己改过的名字不动 */
export function tidyRefNames(doc: CanvasDoc): CanvasDoc {
  let out = doc
  const done: CanvasNode[] = []
  for (const ref of refsIn(doc)) {
    const label = labelOf(ref.name)
    const auto = !label || (!ref.named && (label === '参考图' || looksLikeFile(ref.name)))
    const name = auto ? nextRefName(out.nodes) : done.some((n) => n.type === 'ref' && labelOf(n.name) === label) ? freeRefName(ref.name, out.nodes) : ref.name
    if (name !== ref.name) out = renameRefIn(out, ref.id, name)
    done.push({ ...ref, name })
  }
  return out
}
