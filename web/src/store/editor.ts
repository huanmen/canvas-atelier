/** 高级节点编辑器（管理员）：打开、和里面的编辑器传话、把卡片和工作流送过去、把成图拿回来 */
import { REF_SLOT, type Workflow } from '../content/workflows'
import * as api from '../lib/api'
import { uid } from '../lib/format'
import { reasonOf } from '../lib/http'
import { freeRefName } from '../lib/refs'
import { addNode, blankGen, focusNode } from './canvas'
import { generate } from './jobs'
import { activeCanvas, useStudio, type EditorState } from './studio'
import { toast } from './ui'

const set = useStudio.setState
const get = useStudio.getState

export const editorFrame = (run: number) => `comfy-${run}`
const frameOf = (run: number) => document.querySelector<HTMLIFrameElement>(`iframe[name="${editorFrame(run)}"]`)

/** 编辑器所在的网站，只和它传话 */
let home = ''
/** 编辑器有没有说过话。网关还是旧版时它不会说，就按页面载完算 */
let talks = false
/** 编辑器画好后要打开的节点图 */
let waiting: { id: string; name: string; graph: Record<string, unknown> } | null = null

/** 等待期间可能又点了重新打开，或者退出了登录，旧的那次不再改状态 */
const patch = (run: number, part: Partial<EditorState>) => set((s) => (s.editor.run === run ? { editor: { ...s.editor, ...part } } : s))

/** 在当前页面切到节点编辑器。已经打开过就直接切过去 */
export async function openEditor(again = false) {
  const { editor } = get()
  if (!again && editor.phase !== 'idle' && editor.phase !== 'failed') return set({ editor: { ...editor, open: true } })
  const run = editor.run + 1
  talks = false
  set({ editor: { ...editor, open: true, phase: 'handoff', step: '', error: '', run } })
  try {
    const { action, fields } = await api.comfyHandoff()
    if (get().editor.run !== run) return
    // 找不到框架时提交表单会弹出新窗口，宁可报错
    if (!frameOf(run)) throw new Error('页面还没准备好，请再试一次')
    home = new URL(action).origin
    patch(run, { phase: 'loading' })
    submitTo(editorFrame(run), action, fields)
  } catch (err) {
    patch(run, { phase: 'failed', error: reasonOf(err) })
  }
}
export const closeEditor = () => set((s) => ({ editor: { ...s.editor, open: false } }))

/** 页面载完了。编辑器会自己报进度时，等它说画好了再撤过渡画面 */
export function editorLoaded(run: number) {
  if (get().editor.phase === 'loading') setTimeout(() => !talks && get().editor.phase === 'loading' && arrive(run), 5000)
}
function arrive(run: number) {
  patch(run, { phase: 'ready' })
  tellTheme()
  sendWaiting()
}

const tell = (type: string, data: object) => frameOf(get().editor.run)?.contentWindow?.postMessage({ source: 'canvas-studio', type, ...data }, home)
export const tellTheme = () => get().editor.phase === 'ready' && tell('theme', { theme: get().theme })
const sendWaiting = () => waiting && get().editor.phase === 'ready' && tell('load', waiting)

/** 编辑器说的话。返回取消监听 */
export function listenEditor() {
  const onMessage = ({ origin, source, data }: MessageEvent) => {
    const { run } = get().editor
    if (!home || origin !== home || source !== frameOf(run)?.contentWindow || data?.source !== 'comfy-editor') return
    talks = true
    if (data.type === 'step') patch(run, { step: data.step })
    if (data.type === 'ready') {
      arrive(run)
      if (!data.nodes) toast('节点清单还没有读到。等共享显卡开机后，点右上角重新打开编辑器')
    }
    if ((data.type === 'loaded' || data.type === 'failed') && waiting?.id === data.id) {
      toast(data.type === 'loaded' ? `已在新标签里打开「${waiting!.name}」` : `「${waiting!.name}」没有打开：${data.error}`)
      waiting = null
    }
    if (data.type === 'images' && Array.isArray(data.images)) {
      const fresh = data.images.filter((x: unknown): x is string => typeof x === 'string' && /^[\w-]+$/.test(x))
      set((s) => ({ editor: { ...s.editor, images: [...new Set([...s.editor.images, ...fresh])] } }))
    }
  }
  window.addEventListener('message', onMessage)
  return () => {
    window.removeEventListener('message', onMessage)
    waiting = null
  }
}

/** 切到编辑器，把节点图在新标签里打开 */
async function openGraph(name: string, body: api.JobRequest) {
  void openEditor()
  const id = uid()
  try {
    const graph = await api.editorGraph(body)
    waiting = { id, name, graph }
    sendWaiting()
  } catch (err) {
    toast(`「${name}」没有打开：${reasonOf(err)}`)
  }
}

/** 把一张生图卡的描述、设定和参考图原样带到编辑器 */
export const openCard = (nodeId: string, name: string) => generate(nodeId, (body) => openGraph(name, body))

const only = (flow: Workflow) => {
  const gens = flow.cards.filter((c) => c.type === 'gen')
  return gens.length === 1 ? gens[0] : undefined
}
/** 能在编辑器里打开的自带工作流：只有一步的。几步连起来的在画布上用 */
export const opens = (flow: Workflow) => !!only(flow)
export function openFlow(flow: Workflow) {
  const card = only(flow)
  if (!card) return
  const styleId = card.styleId ?? 'qwen'
  const { mode, tool, outRatio } = card
  void openGraph(flow.name, {
    canvasId: '', nodeId: '', styleId, templateId: card.templateId, source: 'shared',
    ratio: outRatio ?? card.ratio ?? blankGen(styleId).ratio, outRatio: mode === 'i2i' ? outRatio : undefined,
    prompt: tool ? '' : (card.prompt ?? '').replace(REF_SLOT, '').trim(),
    mode: tool ?? (mode === 'i2i' ? 'edit' : mode), factor: tool === 'upscale' ? 2 : undefined, references: [],
  })
}

/** 把编辑器里画好的图放到画布上，当参考图用 */
export function bringImages() {
  const { images } = get().editor
  let last = ''
  for (const id of images) last = addNode({ type: 'ref', name: freeRefName('编辑器成图', activeCanvas(get()).nodes), named: true, image: { kind: 'remote', url: `/_studio/comfy-asset/${id}` }, weight: 60 })
  set((s) => ({ editor: { ...s.editor, images: [], open: false } }))
  if (last) setTimeout(() => focusNode(last), 60)
  toast(`已把 ${images.length} 张图放到画布`)
}

/** 用表单 POST 提交，跳转码不进网址 */
function submitTo(target: string, action: string, fields: Record<string, string>) {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = action
  form.target = target
  for (const [key, value] of Object.entries(fields)) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = key
    input.value = value
    form.append(input)
  }
  document.body.append(form)
  form.submit()
  form.remove()
}
