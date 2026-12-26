import { Aperture, Box, Brush, Grid2x2, Mountain, Paintbrush, PenLine, PersonStanding, Rotate3d, Scissors, SmilePlus, Sparkles, SquareDashedMousePointer, Type, ZoomIn } from 'lucide-react'
import { useState } from 'react'
import { lookOf } from '../../content/library'
import { sceneOf } from '../../content/scenes'
import type { Scene } from '../../types'

const ICON: Record<Scene, typeof Brush> = {
  draw: Brush, restyle: Paintbrush, edit: SquareDashedMousePointer, pose: PersonStanding, line: PenLine, turnaround: Rotate3d, faces: SmilePlus, comic: Grid2x2,
  upscale: ZoomIn, cutout: Scissors, poster: Type, product: Box, photo: Aperture, scenery: Mountain, anime: Sparkles,
}

/** 生图卡和任务的小标识：用了模板显示效果图，否则按画的内容给一个图标 */
export function GenMark({ of, size }: { of: Parameters<typeof lookOf>[0]; size: number }) {
  const { preview } = lookOf(of)
  // 我的模板可能已经被存它的人删掉了，效果图取不到就用图标
  const [gone, setGone] = useState('')
  const Icon = ICON[sceneOf(of)]
  return preview && gone !== preview
    ? <img src={preview} alt="" draggable={false} onError={() => setGone(preview)} className="shrink-0 rounded object-cover" style={{ width: size, height: size }} />
    : <span aria-hidden className="flex shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent" style={{ width: size, height: size }}><Icon size={size * 0.64} /></span>
}
