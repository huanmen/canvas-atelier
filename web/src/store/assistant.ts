/** AI 润色和 AI 助手 */
import { TEMPLATE_MAP, TEMPLATES } from '../content/templates'
import { lookOf } from '../content/library'
import { needsImage } from '../content/sharedModels'
import * as api from '../lib/api'
import type { Intent } from '../lib/assistant'
import { imageData, thumbnail } from '../lib/files'
import { uid } from '../lib/format'
import { ApiError, reasonOf } from '../lib/http'
import { currentChatModel, polishModelOf } from '../lib/models'
import { findMentions, labelOf, nodeOptions, refsIn, splitPrompt, type Mention } from '../lib/refs'
import type { CanvasDoc, CanvasNode, ChatMessage, ChatReference, GenNode, ImageSource, UserId } from '../types'
import { runAgent } from './agent'
import { patchNode, targetGen } from './canvas'
import { fullPrompt, usedRefs, wordsOf } from './jobs'
import { activeCanvas, activeSession, EMPTY_DRAFT, realId, useStudio } from './studio'
import { ensureSession } from './sync'
import { openSettings, patchDraft, toast } from './ui'

const set = useStudio.setState
const get = useStudio.getState

/** 当前能用的对话模型；没有时提示去设置 */
function chatModel(polish = false) {
  const s = get()
  const { channels, chatModelKey, polishModelKey } = s.spaces[s.userId]
  const model = polish ? polishModelOf(channels, polishModelKey, chatModelKey) : currentChatModel(channels, chatModelKey)
  if (!model) toast('还没有勾选可用的对话模型', { label: '去设置', run: () => openSettings('chat') })
  return model
}

/** 润色时参考图换成的记号，模型要原样留着 */
const TOKEN = (i: number) => `〔图${i + 1}〕`

export async function polishNode(nodeId: string) {
  const { userId } = get()
  const doc = activeCanvas(get())
  const node = doc.nodes.find((n) => n.id === nodeId)
  if (node?.type !== 'gen') return
  if (!wordsOf(doc, node)) return toast('先写一句大白话，我再帮你润色')
  const model = chatModel(true)
  if (!model) return
  const pieces = splitPrompt(node.prompt.trim(), refsIn(doc))
  const refs = [...new Map(pieces.flatMap((p) => (typeof p === 'string' ? [] : [[p.id, p] as const]))).values()]
  const source = pieces.map((p) => (typeof p === 'string' ? p : TOKEN(refs.findIndex((r) => r.id === p.id)))).join('')
  try {
    // 看得懂图的模型，把 @ 到的参考图也给它看
    const images = model.model.supportsImageInput ? await Promise.all(usedRefs(doc, node).slice(0, 3).map((r) => imageData(r.image!))).catch(() => []) : []
    const raw = await api.polish({ text: source, styleName: lookOf(node).name, modelKey: model.key, task: node.mode === 'edit' ? 'edit' : needsImage(node.mode) ? 'restyle' : 'draw', images })
    // 等待期间可能换了画布、退出了登录或删了卡片
    const s = get()
    if (s.phase !== 'ready' || s.userId !== userId || activeCanvas(s).id !== realId(doc.id)) return
    // 模型漏掉的参考图补回最前面，不能润色完就不用图了
    const kept = refs.map((r, i) => ({ r, on: raw.includes(TOKEN(i)) }))
    const text = kept.reduce((t, { r }, i) => t.replaceAll(TOKEN(i), ` @${labelOf(r.name)} `), kept.filter((k) => !k.on).map(({ r }) => `@${labelOf(r.name)} `).join('') + raw)
    patchNode(nodeId, { prompt: text.replace(/[ \t]+/g, ' ').replace(/ ([，。；、！？])/g, '$1').trim(), polishedFrom: node.prompt }, userId, doc.id)
    toast('已润色，不满意可以点「撤回润色」')
  } catch (err) {
    toast(`没有润色成功：${reasonOf(err)}`)
  }
}
/** 换回润色之前的描述 */
export function undoPolish({ id, prompt, polishedFrom }: GenNode) {
  const { userId } = get()
  const doc = activeCanvas(get())
  if (polishedFrom === undefined) return
  patchNode(id, { prompt: polishedFrom, polishedFrom: undefined })
  toast('已换回润色前的描述', { label: '恢复润色', run: () => patchNode(id, { prompt, polishedFrom }, userId, doc.id) })
}

// ---- AI 助手 ----
/** 按消息 ID 找，不看当前会话：等回复时切走了，也会写回原来那个会话 */
const patchMessage = (userId: UserId, id: string, patch: Partial<ChatMessage>) =>
  set((s) => {
    const book = s.chats[userId]
    if (!book) return s
    const sessions = book.sessions.map((c) => (c.messages.some((m) => m.id === id) ? { ...c, messages: c.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) } : c))
    return { chats: { ...s.chats, [userId]: { ...book, sessions } } }
  })

/** 在当前会话里加上一问一答，答的部分稍后写入。会话用第一句话命名 */
function ask(userId: UserId, question: Pick<ChatMessage, 'text' | 'images' | 'references'>) {
  const askId = uid()
  const replyId = uid()
  const sessionId = activeSession(get()).id
  set((s) => {
    const book = s.chats[userId]
    const sessions = book.sessions.map((c) =>
      c.id === sessionId
        ? {
            ...c,
            title: c.messages.length ? c.title : question.text.replace(/\s+/g, ' ').trim().slice(0, 30),
            updatedAt: Date.now(),
            messages: [...c.messages, { id: askId, role: 'user' as const, suggestions: [], ...question }, { id: replyId, role: 'assistant' as const, text: '', suggestions: [], streaming: true }],
          }
        : c,
    )
    return { chats: { ...s.chats, [userId]: { ...book, sessions } } }
  })
  return { askId, replyId, sessionId }
}

/** 没成功的回复，点「再试一次」时重新执行。只留在内存里 */
const retries = new Map<string, () => void>()
export const canRetry = (id: string) => retries.has(id)
export const retryReply = (id: string) => retries.get(id)?.()

/** 执行一次请求，把结果或失败原因写进等待中的那条回复 */
function answer(userId: UserId, replyId: string, work: () => Promise<Partial<ChatMessage>>) {
  const run = async () => {
    retries.delete(replyId)
    patchMessage(userId, replyId, { text: '', steps: undefined, streaming: true, failed: false })
    try {
      patchMessage(userId, replyId, { ...(await work()), streaming: false })
    } catch (err) {
      retries.set(replyId, () => void run())
      patchMessage(userId, replyId, { text: `没有收到回复：${reasonOf(err)}`, streaming: false, failed: true })
    }
  }
  void run()
}

/** 当前会话能不能接着说 */
function readyToAsk() {
  const session = activeSession(get())
  if (session.load) toast(session.load === 'failed' ? '这个会话还没读出来，请先重试或新建会话' : '正在读取这个会话，稍等一下')
  else if (session.messages.some((m) => m.streaming)) toast('助手还在回复上一条，等它写完再发')
  else return true
  return false
}

/** 把节点换成模型能读的内容：文字说明，加上图片本身 */
function describeNode(node: CanvasNode, doc: CanvasDoc): { text: string; source: ImageSource | null } {
  if (node.type === 'text') return { text: node.text.trim() || '（这张卡还没有写内容）', source: null }
  if (node.type === 'ref') return node.image ? { text: `参考图「${node.name}」，参考权重 ${node.weight}%`, source: node.image } : { text: '（这张卡还没有放图片）', source: null }
  const current = fullPrompt(doc, node)
  if (!node.result) return { text: current ? `还没出图，画面描述是：${current}` : '（还没出图，也没有写画面描述）', source: null }
  const { templateId, ratio, prompt, url } = node.result
  const { name } = lookOf(node.result)
  return { text: `已出图，${templateId ? `用的模板是「${name}」` : `${name}画风`}，画幅 ${ratio}。出图时的描述：${prompt || current || '没有留下描述'}`, source: { kind: 'remote', url } }
}

interface Outgoing {
  /** 对话里显示的字 */
  text: string
  /** 真正发给模型的话，不填就是 text */
  ask?: string
  intent?: Intent
  images?: string[]
  mentions?: Mention[]
}

/** 返回是否已经发出；没发出时调用方要保留用户写的内容 */
export function sendChat({ text, ask: words, intent, images = [], mentions: picked = [] }: Outgoing): boolean {
  if ((!text.trim() && !images.length) || !readyToAsk()) return false
  const s = get()
  const { userId } = s
  const space = s.spaces[userId]
  const model = chatModel()
  if (!model) return false

  const doc = activeCanvas(s)
  const options = nodeOptions(doc)
  const { mentions } = findMentions(text, picked, options)
  // 快捷指令说的是“选中的那张生图卡”，把它的描述一起带上
  const gen = intent && !mentions.length ? targetGen() : null
  if (gen && (fullPrompt(doc, gen) || gen.result)) mentions.push({ nodeId: gen.id, label: options.find((o) => o.nodeId === gen.id)!.label })
  const parts: { mention: Mention; type: CanvasNode['type']; text: string; source: ImageSource | null }[] = []
  for (const mention of mentions) {
    const home = [doc, ...space.canvases].find((c) => c.nodes.some((n) => n.id === mention.nodeId))
    const node = home?.nodes.find((n) => n.id === mention.nodeId)
    if (!home || !node) {
      toast(`「@${mention.label}」对应的卡片已经删掉了，请去掉这处引用或重新选`)
      return false
    }
    parts.push({ mention, type: node.type, ...describeNode(node, home) })
  }

  const asked = text.trim() || '请看看这张图，并给我创作建议'
  const { reasoningEffort } = space
  const history = activeSession(s).messages.filter((m) => !m.failed && m.text).slice(-10).map(({ role, text: said, steps }) => ({ role, text: steps?.length ? `${said}\n（当时在画布上做了：${steps.filter((x) => x.ok).map((x) => x.text).join('；')}）` : said }))
  const { askId, replyId, sessionId } = ask(userId, { text: asked, images, references: parts.map(({ mention, type }) => ({ ...mention, type })) })
  // 会话记录里只留小图；发给模型的仍是原图
  if (images.length) void Promise.all(images.map(thumbnail)).then((small) => patchMessage(userId, askId, { images: small }))
  answer(userId, replyId, async () => {
    const references = await Promise.all(parts.map(async ({ mention, text: content, source }): Promise<ChatReference> => {
      if (!source) return { ...mention, text: content }
      try {
        return { ...mention, text: content, image: await imageData(source) }
      } catch (err) {
        // 图片取不到就不发：只剩一个名字，模型会瞎猜
        throw new Error(`引用的「${mention.label}」${reasonOf(err)}`)
      }
    }))
    const chat = async () => {
      const reply = await api.chat({ sessionId: await ensureSession(sessionId), text: words ?? asked, modelKey: model.key, reasoningEffort, images, references })
      return { ...reply, storyboard: intent === 'storyboard' && reply.suggestions.length > 1 }
    }
    if (intent) return chat()
    try {
      return await runAgent({
        home: { userId, canvasId: doc.id }, text: asked, modelKey: model.key, reasoningEffort, images, references, history, messageId: replyId,
        onStep: (steps) => patchMessage(userId, replyId, { steps }),
      })
    } catch (err) {
      // 这个模型不会用工具：退回只聊天
      if (err instanceof ApiError && err.code === 'tools_unsupported') return chat()
      throw err
    }
  })
  return true
}

/** 发送对话框里写好的内容 */
export function sendDraft() {
  const s = get()
  if (sendChat(s.drafts[s.userId])) patchDraft(() => EMPTY_DRAFT)
}

/** 帮我选模板：由服务器挑选，结果写进对话，不替用户勾选 */
export function askTemplates(need: string): boolean {
  const { userId } = get()
  if (!need.trim() || !readyToAsk()) return false
  set({ rightOpen: true, rightTab: 'chat' })
  const { replyId } = ask(userId, { text: `帮我选模板：${need.trim()}` })
  answer(userId, replyId, async () => {
    const ids = await api.pickTemplates(need.trim(), TEMPLATES.map(({ id, name, intro }) => ({ id, name, intro })))
    const templateIds = [...new Set(ids)].filter((id) => TEMPLATE_MAP.has(id))
    return {
      templateIds,
      text: templateIds.length
        ? `按你的需求找到 ${templateIds.length} 个模板。勾上想用的，就能在发送按钮旁边的「模板」里选到；点说明可以先看正文。`
        : '没有找到对得上的模板。换个说法试试，写清楚要做什么，比如角色、分镜、海报或商品图。',
    }
  })
  return true
}
