/** 内置示意图：配方 → SVG → 位图，用于画风封面和示例参考图。用户的成图来自服务器，不走这里。 */
import type { ArtSpec, Mood, Ratio, SceneId } from '../types'
import { makeRng, type Rng } from './kit'
import { animeAvatar, character, portrait } from './people'
import { animeScene, cinema, ink, jiangnan } from './places'
import { moss, poster, product } from './things'

export const RATIO_SIZE: Record<Ratio, [number, number]> = {
  '1:1': [960, 960],
  '3:4': [900, 1200],
  '2:3': [800, 1200],
  '9:16': [720, 1280],
  '4:3': [1200, 900],
  '3:2': [1200, 800],
  '16:9': [1280, 720],
}

const SCENES: Record<SceneId, (r: Rng, w: number, h: number, mood: Mood[], word?: string) => string> = {
  portrait,
  product,
  poster,
  cinema,
  character,
  ink,
  'anime-avatar': animeAvatar,
  'anime-scene': animeScene,
  moss,
  jiangnan: (r, w, h, mood) => jiangnan(r, w, h, mood),
}

export function renderSvg(spec: ArtSpec) {
  const [w, h] = RATIO_SIZE[spec.ratio]
  const body = SCENES[spec.scene](makeRng(spec.seed), w, h, spec.mood, spec.word)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`
}

export const artKey = (a: ArtSpec) => `${a.scene}|${a.seed}|${a.ratio}|${a.mood.join(',')}|${a.word ?? ''}`

async function rasterize(spec: ArtSpec, scale: number, type: string): Promise<Blob> {
  const [w, h] = RATIO_SIZE[spec.ratio]
  const img = new Image()
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderSvg(spec))
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('画面导出失败'))), type, 0.93))
}

// 逐张绘制，每张之间让出主线程：首屏先出界面，画随后一张张补上
let line: Promise<unknown> = new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)))
function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const next = line.then(work)
  line = next.catch(() => {}).then(() => new Promise((ok) => setTimeout(ok, 0)))
  return next
}

const cache = new Map<string, Promise<string>>()
const ready = new Map<string, string>()

/** 已经画好的图可同步取到，避免重新挂载时闪一下 */
export const peekArt = (spec: ArtSpec, thumb: boolean) => ready.get(artKey(spec) + (thumb ? '@s' : ''))

export function loadArt(spec: ArtSpec, thumb: boolean): Promise<string> {
  const key = artKey(spec) + (thumb ? '@s' : '')
  let task = cache.get(key)
  if (!task) {
    task = enqueue(() => rasterize(spec, thumb ? 0.4 : 1, 'image/jpeg')).then((b) => {
      const url = URL.createObjectURL(b)
      ready.set(key, url)
      return url
    })
    task.catch(() => cache.delete(key))
    cache.set(key, task)
  }
  return task
}
