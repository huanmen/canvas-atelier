/**
 * 共享显卡上已经装好的模型。每个画风和模板都固定用其中一个（见 styles.ts 的 engine），
 * 所以换模型就是换到用它的画风，服务器按 styleId 就能选对工作流。
 */
import type { GenMode, GenNode, StyleId } from '../types'
import { STYLE_MAP, type StylePreset } from './styles'

export interface SharedModel {
  name: string
  engine: StylePreset['engine']
  /** 从别的模型换过来时用哪个画风 */
  styleId: StyleId
  /** 卡片上能选的作画方式，第一项是默认。没有这一项时只按描述和参考图画，不用选 */
  modes?: GenMode[]
  /** 图生图、改图时一次最多用几张参考图，没写就是 1 */
  maxRefs?: number
}

export const MODE_NAME: Record<GenMode, string> = { t2i: '文字生图', i2i: '图生图', edit: '改图', redraw: '图生图', pose: '按姿势', line: '按线稿' }
/** 必须在描述里 @ 一张参考图才能画，没有参考强度 */
export const needsImage = (mode?: GenMode) => mode === 'i2i' || mode === 'edit' || mode === 'pose' || mode === 'line'
/** 出图固定跟着参考图的比例 */
export const followsImage = (mode?: GenMode) => mode === 'pose' || mode === 'line'

/** 改图工作流和要参考图的模板默认用哪个模型 */
export const EDIT_STYLE: StyleId = 'qwen'

export const SHARED_MODELS: SharedModel[] = [
  { name: 'Krea 2', engine: 'Krea', styleId: 'portrait' },
  { name: 'Qwen Image 2.1', engine: 'Qwen', styleId: 'qwen', modes: ['t2i', 'i2i', 'edit', 'pose'], maxRefs: 3 },
  { name: 'FLUX.2 Klein', engine: 'Klein', styleId: 'klein', modes: ['t2i', 'i2i', 'edit'], maxRefs: 3 },
  { name: 'Z-Image Turbo', engine: 'Z-Image', styleId: 'zimage', modes: ['t2i', 'pose', 'line'] },
  { name: 'MOSS', engine: '通用', styleId: 'moss', modes: ['t2i', 'redraw', 'edit'] },
  { name: 'Anima 动漫', engine: 'Anima', styleId: 'anima', modes: ['t2i'] },
  { name: 'Anything V5', engine: 'Anything', styleId: 'anime-avatar' },
]

/** 这个画风在共享显卡上用哪个模型 */
export const sharedModelOf = (styleId: StyleId) => SHARED_MODELS.find((m) => m.engine === STYLE_MAP[styleId].engine)!

/** 这张卡能选哪些作画方式；外部模型和没有这一项的模型是空的 */
export const modesOf = (node: Pick<GenNode, 'source' | 'styleId'>) => (node.source === 'shared' ? (sharedModelOf(node.styleId).modes ?? []) : [])

/** 连上参考图时自动用哪种方式：改图最稳，原图不会走样 */
export const refModeOf = (styleId: StyleId) => {
  const modes = modesOf({ source: 'shared', styleId })
  return modes.includes('edit') ? 'edit' : modes[1]
}

/** 接上参考图后加在描述前面的话。后面是原来的描述 */
export const leadOf = (mention: string) => `以 ${mention} 为主角，保留它的样貌特征，画成下面的画面。\n`
export const LEAD = /^以 @\S+ 为主角，保留它的样貌特征，画成下面的画面。\s*/

/** 这张卡现在只按文字画，接了参考图也不会用上。官方的参考图模板自己会用 */
export const wordsOnly = (node: Pick<GenNode, 'source' | 'styleId' | 'tool' | 'mode' | 'flow'>, needsRef: boolean) =>
  node.source === 'shared' && !node.tool && !needsRef && node.mode === 't2i' && (!!node.flow || modesOf(node).includes('t2i'))

/** 固定了工作流的卡片，这个模型能不能接着画 */
export const fits = (model: SharedModel, node: Pick<GenNode, 'mode' | 'flow' | 'templateId'>, styleOnly: boolean) => {
  if (!node.flow) return true
  if (styleOnly) return model.engine === 'Krea'
  return !node.mode || node.mode === 't2i' || !!model.modes?.includes(node.mode)
}

/** 图生图、改图时能不能另选出图比例 */
export const canResize = (node: Pick<GenNode, 'styleId'>) => node.styleId === 'qwen' || node.styleId === 'klein'

/** 换模型或画风后用哪种作画方式：选过的还能用就不动；连着参考图时用得上它 */
export function modeAfter(styleId: StyleId, node: Pick<GenNode, 'mode' | 'modeLocked'>, hasRef: boolean): GenMode | undefined {
  const modes = modesOf({ source: 'shared', styleId })
  if (!modes.length) return undefined
  if (node.mode && modes.includes(node.mode) && (node.mode !== 't2i' || node.modeLocked || !hasRef)) return node.mode
  return (hasRef && refModeOf(styleId)) || modes[0]
}
