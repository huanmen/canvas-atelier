/** 每张生图卡在画什么：决定空卡片上的小插图和左上角的小图标 */
import type { GenNode, Scene, StyleId } from '../types'

const STYLE_SCENE: Partial<Record<StyleId, Scene>> = {
  portrait: 'photo', zimage: 'photo', product: 'product', poster: 'poster', cinema: 'scenery', ink: 'scenery', 'anime-scene': 'scenery', character: 'anime', anima: 'anime', 'anime-avatar': 'anime',
}
export const sceneOf = ({ tool, flow, mode, styleId }: Pick<GenNode, 'styleId'> & Partial<Pick<GenNode, 'tool' | 'flow' | 'mode'>>): Scene => {
  if (tool) return tool
  if (flow?.scene) return flow.scene
  if (mode === 'edit' || mode === 'pose' || mode === 'line') return mode
  if (mode === 'i2i' || mode === 'redraw') return 'restyle'
  return STYLE_SCENE[styleId] ?? 'draw'
}
