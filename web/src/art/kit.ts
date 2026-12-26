/** 绘图小工具：可复现随机数、色彩混合、山脊线、颗粒与天气叠层 */
import { GLYPHS } from './glyphs'
import type { Mood } from '../types'

export type Rng = () => number

export function makeRng(seed: number): Rng {
  let a = (seed * 2654435761) >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  next()
  next()
  return next
}

export const n = (v: number) => Math.round(v * 10) / 10
export const range = (r: Rng, a: number, b: number) => a + (b - a) * r()
export const pick = <T>(r: Rng, list: readonly T[]): T => list[Math.floor(r() * list.length) % list.length]
export const times = (count: number, f: (i: number) => string) => Array.from({ length: count }, (_, i) => f(i)).join('')

function toRgb(hex: string) {
  const v = parseInt(hex.slice(1), 16)
  return [v >> 16, (v >> 8) & 255, v & 255]
}

/** 两色混合，t=0 取 a，t=1 取 b */
export function mix(a: string, b: string, t: number) {
  const x = toRgb(a)
  const y = toRgb(b)
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')
}

export const linear = (id: string, stops: [number, string, number?][], vertical = true) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="${vertical ? 0 : 1}" y2="${vertical ? 1 : 0}">${stops
    .map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a ?? 1}"/>`)
    .join('')}</linearGradient>`

export const radial = (id: string, stops: [number, string, number?][], cx = 0.5, cy = 0.5, r = 0.5) =>
  `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}">${stops
    .map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a ?? 1}"/>`)
    .join('')}</radialGradient>`

export const blur = (id: string, d: number) =>
  `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${d}"/></filter>`

/** 起伏自然的山脊线，闭合到画面底部 */
export function ridge(r: Rng, w: number, bottom: number, base: number, amp: number, detail = 1) {
  const waves = Array.from({ length: 6 }, (_, i) => ({
    f: (i + 1) * range(r, 0.7, 1.5) * detail,
    p: r() * 6.28,
    a: amp / Math.pow(i + 1, 1.15),
  }))
  const step = w / 90
  let d = `M0 ${bottom}`
  for (let x = 0; x <= w + step; x += step) {
    const t = x / w
    let y = base
    for (const v of waves) y -= Math.abs(Math.sin(t * v.f * 3.14 + v.p)) * v.a
    d += `L${n(x)} ${n(y + (r() - 0.5) * amp * 0.035)}`
  }
  return `${d}L${w} ${bottom}Z`
}

/** 用矢量轮廓写一个字 */
export const glyph = (char: string, x: number, y: number, size: number, fill: string, extra = '') =>
  GLYPHS[char]
    ? `<path transform="translate(${n(x)} ${n(y)}) scale(${size / 1000})" d="${GLYPHS[char]}" fill="${fill}" ${extra}/>`
    : ''

export const column = (text: string, x: number, y: number, size: number, fill: string, gap = 1.12) =>
  [...text].map((c, i) => glyph(c, x, y + i * size * gap, size, fill)).join('')

export const row = (text: string, x: number, y: number, size: number, fill: string, gap = 1.1) =>
  [...text].map((c, i) => glyph(c, x + i * size * gap, y, size, fill)).join('')

export const grain = (w: number, h: number, amount = 0.16) =>
  `<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".82" numOctaves="2" seed="7"/><feColorMatrix values="0 0 0 0 .5  0 0 0 0 .5  0 0 0 0 .5  1.6 0 0 0 -.5"/></filter>` +
  `<rect width="${w}" height="${h}" filter="url(#grain)" opacity="${amount}" style="mix-blend-mode:overlay"/>`

export const vignette = (w: number, h: number, amount = 0.4) =>
  `<defs>${radial('vig', [[0.55, '#000', 0], [1, '#000', amount]], 0.5, 0.46, 0.78)}</defs><rect width="${w}" height="${h}" fill="url(#vig)"/>`

/** 天气与时间：由提示词里的“雨 / 雪 / 夜 / 夕阳 / 花”触发 */
export function weather(r: Rng, w: number, h: number, mood: Mood[]) {
  let out = ''
  if (mood.includes('night'))
    out += `<rect width="${w}" height="${h}" fill="#24345e" opacity=".62" style="mix-blend-mode:multiply"/>`
  if (mood.includes('dusk'))
    out += `<defs>${linear('dusk', [[0, '#ff9a5a', 0.15], [0.6, '#ff7a4a', 0.42], [1, '#7a3560', 0.5]])}</defs><rect width="${w}" height="${h}" fill="url(#dusk)" style="mix-blend-mode:soft-light"/><rect width="${w}" height="${h}" fill="url(#dusk)" opacity=".25"/>`
  if (mood.includes('rain'))
    out += `<g stroke="#fff" stroke-linecap="round">${times(80, () => {
      const x = r() * w * 1.1
      const y = r() * h
      const l = range(r, 14, 54)
      return `<path d="M${n(x)} ${n(y)}l${n(-l * 0.16)} ${n(l)}" stroke-width="${n(range(r, 0.8, 2))}" opacity="${n(range(r, 0.15, 0.5))}"/>`
    })}</g>`
  if (mood.includes('snow'))
    out += times(110, () => `<circle cx="${n(r() * w)}" cy="${n(r() * h)}" r="${n(range(r, 1.2, 5.5))}" fill="#fff" opacity="${n(range(r, 0.4, 0.95))}"/>`)
  if (mood.includes('petal'))
    out += times(26, () => {
      const s = range(r, 5, 13)
      return `<path transform="translate(${n(r() * w)} ${n(r() * h)}) rotate(${n(r() * 360)})" d="M0 0C${n(s)} ${n(-s)} ${n(s * 2)} ${n(-s * 0.4)} ${n(s * 1.7)} ${n(s * 0.4)}C${n(s)} ${n(s)} ${n(s * 0.3)} ${n(s * 0.6)} 0 0Z" fill="#f6b9c2" opacity="${n(range(r, 0.55, 0.95))}"/>`
    })
  return out
}
