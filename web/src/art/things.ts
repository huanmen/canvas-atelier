/** 物与版式类画面：电商产品、中文海报、MOSS 通用 */
import type { Mood } from '../types'
import { blur, column, glyph, grain, linear, mix, n, pick, radial, range, ridge, row, times, weather, type Rng } from './kit'

export function product(r: Rng, w: number, h: number, mood: Mood[]) {
  const p = pick(r, [
    { wall: '#e9d8c8', floor: '#dcc4b0', body: '#c96f4a', cap: '#3a2a24', arch: '#d8b8a0' },
    { wall: '#d5dfdb', floor: '#bccdc7', body: '#2f6a62', cap: '#d9b877', arch: '#b4c9c2' },
    { wall: '#e6e1ee', floor: '#cfc7dd', body: '#6a5b94', cap: '#e8dcc6', arch: '#c5bbd8' },
    { wall: '#efe4c6', floor: '#e0cf9f', body: '#e8e2d6', cap: '#8a5a34', arch: '#e2ca8e' },
  ])
  const s = Math.min(w / 800, h / 900)
  const dark = mix(p.body, '#120c14', 0.45)
  const light = mix(p.body, '#ffffff', 0.55)
  const kind = Math.floor(r() * 3)
  const label = `<rect x="-52" y="-190" width="104" height="112" fill="#fbf7ef" opacity=".94"/>${row(pick(r, ['清茶', '月白', '山雨', '春山']), -37, -168, 34, '#2b2622', 1.12)}<path d="M-30 -112H30M-18 -98H18" stroke="#2b2622" stroke-width="2.4" opacity=".6"/>`
  const item = [
    `<rect x="-100" y="-290" width="200" height="290" rx="34" fill="url(#glass)"/><rect x="-78" y="-240" width="22" height="200" rx="11" fill="#fff" opacity=".42"/><rect x="-32" y="-332" width="64" height="46" fill="${mix(p.cap, '#ffffff', 0.35)}"/><rect x="-48" y="-428" width="96" height="100" rx="12" fill="url(#cap)"/>${label}`,
    `<path d="M-116 -250C-150 -200 -150 -50 -104 0H104C150 -50 150 -200 116 -250Z" fill="url(#glass)"/><path d="M-116 -190C-128 -140 -126 -80 -108 -40" stroke="#fff" stroke-width="16" opacity=".4" fill="none" stroke-linecap="round"/><rect x="-124" y="-306" width="248" height="62" rx="16" fill="url(#cap)"/>${label}`,
    `<path d="M-46 -400C-40 -300 -122 -270 -122 -140C-122 -50 -84 0 0 0C84 0 122 -50 122 -140C122 -270 40 -300 46 -400Z" fill="url(#glass)"/><ellipse cy="-400" rx="46" ry="12" fill="${dark}"/><path d="M-92 -180C-96 -110 -84 -60 -60 -36" stroke="#fff" stroke-width="15" opacity=".4" fill="none" stroke-linecap="round"/><g fill="none" stroke="#6b7a54" stroke-width="6" stroke-linecap="round"><path d="M0 -400C-10 -500 -60 -560 -70 -640"/><path d="M6 -400C20 -500 70 -540 96 -600"/></g><g fill="${mix(p.wall, '#ffffff', 0.7)}">${times(9, (i) => `<circle cx="${n(-70 + i * 4 + range(r, -26, 26))}" cy="${n(-640 + i * 13)}" r="${n(range(r, 10, 19))}"/>`)}${times(7, (i) => `<circle cx="${n(96 - i * 6 + range(r, -20, 20))}" cy="${n(-600 + i * 13)}" r="${n(range(r, 9, 17))}"/>`)}</g>`,
  ][kind]
  const top = h * 0.72
  return `<defs>${linear('wall', [[0, mix(p.wall, '#ffffff', 0.45)], [1, p.wall]])}${linear('glass', [[0, mix(p.body, light, 0.25)], [0.2, light], [0.5, p.body], [1, dark]], false)}${linear('cap', [[0, mix(p.cap, '#ffffff', 0.35)], [0.4, p.cap], [1, mix(p.cap, '#000000', 0.4)]], false)}${linear('pl', [[0, '#ffffff', 0.75], [0.5, mix(p.floor, '#ffffff', 0.4)], [1, mix(p.floor, '#3a2a2a', 0.22)]], false)}${blur('sh', 20)}${blur('sun', 9)}</defs>
  <rect width="${w}" height="${h}" fill="url(#wall)"/>
  <path d="M${n(w / 2 - 250 * s)} ${n(top + 60 * s)}V${n(h * 0.42)}A${n(250 * s)} ${n(250 * s)} 0 0 1 ${n(w / 2 + 250 * s)} ${n(h * 0.42)}V${n(top + 60 * s)}Z" fill="${p.arch}"/><path d="M${n(w / 2 - 206 * s)} ${n(top + 60 * s)}V${n(h * 0.42)}A${n(206 * s)} ${n(206 * s)} 0 0 1 ${n(w / 2 + 206 * s)} ${n(h * 0.42)}V${n(top + 60 * s)}Z" fill="${mix(p.wall, '#ffffff', 0.62)}"/>
  <g filter="url(#sun)" fill="#fff" opacity=".42" transform="translate(${n(w * range(r, -0.05, 0.12))} 0)">${times(4, (i) => `<path d="M${n(w * (0.05 + i * 0.13))} 0L${n(w * (0.12 + i * 0.13))} 0L${n(w * (0.42 + i * 0.13))} ${n(h * 0.78)}H${n(w * (0.33 + i * 0.13))}Z"/>`)}</g>
  <rect y="${n(h * 0.78)}" width="${w}" height="${n(h * 0.22)}" fill="${p.floor}"/>
  <ellipse cx="${n(w / 2 + 70 * s)}" cy="${n(top + 142 * s)}" rx="${n(330 * s)}" ry="${n(36 * s)}" fill="${mix(p.floor, '#2a1a1a', 0.6)}" opacity=".5" filter="url(#sh)"/>
  <g transform="translate(${n(w / 2)} ${n(top)}) scale(${n(s * 1000) / 1000})">
    <path d="M-240 12V120C-240 156 240 156 240 120V12Z" fill="url(#pl)"/><ellipse cy="12" rx="240" ry="38" fill="${mix(p.floor, '#ffffff', 0.68)}"/>
    <ellipse cx="46" cy="14" rx="150" ry="20" fill="#2a1a1a" opacity=".4" filter="url(#sun)"/>${item}
    <circle cx="190" cy="${n(-14)}" r="34" fill="${mix(p.body, p.cap, 0.4)}"/><circle cx="180" cy="-26" r="10" fill="#fff" opacity=".35"/>
  </g>${weather(r, w, h, mood)}${grain(w, h, 0.16)}`
}

export const POSTER_WORDS = [
  { word: '山', line: '春山可望' },
  { word: '茶', line: '山海寻茶记' },
  { word: '月', line: '夜渡江南' },
  { word: '雨', line: '江南听雨' },
  { word: '秋', line: '秋水长天' },
]

export function poster(r: Rng, w: number, h: number, mood: Mood[], word?: string) {
  const random = pick(r, POSTER_WORDS)
  const t = POSTER_WORDS.find((x) => x.word === word) ?? random
  const p = pick(r, [
    { bg: '#e9e4d6', fg: '#1d2b2e', hot: '#c5432c', cool: '#5f8a83' },
    { bg: '#c8452e', fg: '#f6ecd9', hot: '#f3c25a', cool: '#7f2418' },
    { bg: '#1f3f45', fg: '#eee6d2', hot: '#e59a4c', cool: '#4f8580' },
    { bg: '#e8b44a', fg: '#25201b', hot: '#b93a26', cool: '#f4dc9c' },
  ])
  const m = Math.min(w, h) * 0.065
  const wide = w > h
  const size = wide ? h * 0.72 : Math.min(w * 0.8, h * 0.6)
  const gx = wide ? w * 0.08 : (w - size) / 2 - w * 0.04
  const gy = wide ? h * 0.14 : h * 0.1
  const cs = Math.min(w, h) * 0.058
  const cx = wide ? w * 0.74 : w * 0.68
  const cy = wide ? h * 0.4 : h * 0.34
  return `<rect width="${w}" height="${h}" fill="${p.bg}"/>
  <circle cx="${n(cx)}" cy="${n(cy)}" r="${n(Math.min(w, h) * 0.24)}" fill="${p.hot}"/>
  <g opacity=".9"><path d="${ridge(r, w, h, h * 0.86, h * 0.1, 0.9)}" fill="${p.cool}" opacity=".55"/><path d="${ridge(r, w, h, h * 0.94, h * 0.1, 1.2)}" fill="${p.cool}"/></g>
  <g fill="none" stroke="${p.bg}" stroke-width="2.2" opacity=".55">${times(7, (i) => `<path d="M0 ${n(h * (0.9 + i * 0.016))}C${n(w * 0.25)} ${n(h * (0.87 + i * 0.016))} ${n(w * 0.55)} ${n(h * (0.95 + i * 0.014))} ${w} ${n(h * (0.89 + i * 0.016))}"/>`)}</g>
  ${glyph(t.word, gx, gy, size, p.fg)}
  ${column(t.line, w - m - cs, m * 1.1, cs, p.fg, 1.24)}
  <path d="M${n(w - m - cs * 1.45)} ${n(m * 1.1)}V${n(m * 1.1 + t.line.length * cs * 1.24)}" stroke="${p.fg}" stroke-width="2"/>
  <rect x="${n(m)}" y="${n(h - m - cs * 1.25)}" width="${n(cs * 1.25)}" height="${n(cs * 1.25)}" rx="4" fill="${p.fg}"/>${glyph('记', m + cs * 0.17, h - m - cs * 1.1, cs * 0.9, p.bg)}
  ${row('山海集', m + cs * 1.7, h - m - cs * 0.92, cs * 0.62, p.fg, 1.3)}
  ${weather(r, w, h, mood)}${grain(w, h, 0.36)}`
}

export function moss(r: Rng, w: number, h: number, mood: Mood[]) {
  const p = pick(r, [
    { sky: ['#e3e8dc', '#b9c7b0'], moss: ['#a7bf5e', '#3f6b3c'], stone: '#8d918c' },
    { sky: ['#dfe6e8', '#a9bdc0'], moss: ['#8fb27a', '#2f5d4c'], stone: '#7f8a90' },
    { sky: ['#efe6d2', '#cbb991'], moss: ['#c2b957', '#5e6f35'], stone: '#a0937f' },
  ])
  const dots = (cx: number, cy: number, rx: number, ry: number) =>
    times(130, () => {
      const a = range(r, 3.2, 6.2)
      const q = Math.sqrt(r())
      const x = cx + Math.cos(a) * rx * q
      const y = cy + Math.sin(a) * ry * q
      return `<circle cx="${n(x)}" cy="${n(y)}" r="${n(range(r, 1.6, 5))}" fill="${mix(p.moss[r() > 0.45 ? 0 : 1], r() > 0.6 ? '#ffffff' : p.moss[0], 0.35)}" opacity="${n(range(r, 0.35, 0.9))}"/>`
    })
  const mound = (cx: number, cy: number, rx: number, ry: number, depth: number) =>
    `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}" fill="url(#mo)"/><ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}" fill="${p.sky[1]}" opacity="${n(depth)}"/>${depth < 0.3 ? dots(cx, cy, rx, ry) : ''}`
  const stone = (cx: number, cy: number, s: number) =>
    `<ellipse cx="${n(cx + s * 0.1)}" cy="${n(cy + s * 0.38)}" rx="${n(s * 1.1)}" ry="${n(s * 0.2)}" fill="#1d2b20" opacity=".45" filter="url(#ms)"/><path d="M${n(cx - s)} ${n(cy + s * 0.36)}C${n(cx - s * 1.06)} ${n(cy - s * 0.35)} ${n(cx - s * 0.4)} ${n(cy - s * 0.72)} ${n(cx + s * 0.12)} ${n(cy - s * 0.66)}C${n(cx + s * 0.8)} ${n(cy - s * 0.6)} ${n(cx + s * 1.1)} ${n(cy)} ${n(cx + s)} ${n(cy + s * 0.38)}Z" fill="url(#st)"/>`
  const sprout = (x: number, y: number, s: number) =>
    `<g transform="translate(${n(x)} ${n(y)}) scale(${n(s * 100) / 100})"><path d="M0 0C2 -30 -2 -50 4 -80" stroke="${p.moss[1]}" stroke-width="4" fill="none"/><path d="M4 -80C-30 -110 -46 -84 -40 -70C-24 -62 -6 -66 4 -80ZM4 -80C34 -118 56 -94 48 -76C32 -64 14 -68 4 -80Z" fill="${p.moss[0]}"/></g>`
  const cx = w * range(r, 0.36, 0.64)
  const u = Math.min(w, h) / 900
  return `<defs>${linear('msky', [[0, p.sky[0]], [1, p.sky[1]]])}${radial('mo', [[0, mix(p.moss[0], '#ffffff', 0.25)], [0.45, p.moss[0]], [1, p.moss[1]]], 0.38, 0.12, 0.85)}${radial('st', [[0, mix(p.stone, '#ffffff', 0.55)], [0.6, p.stone], [1, mix(p.stone, '#1a2020', 0.5)]], 0.32, 0.18, 0.95)}${blur('ms', 12)}${blur('mf', 34)}${radial('su', [[0, '#fffbe6', 0.95], [1, '#fffbe6', 0]])}</defs>
  <rect width="${w}" height="${h}" fill="url(#msky)"/><circle cx="${n(cx)}" cy="${n(h * 0.3)}" r="${n(h * 0.42)}" fill="url(#su)"/><circle cx="${n(cx)}" cy="${n(h * 0.3)}" r="${n(h * 0.11)}" fill="#fffdf2" opacity=".85"/>
  ${mound(w * 0.14, h * 0.78, w * 0.32, h * 0.3, 0.62)}${mound(w * 0.86, h * 0.8, w * 0.36, h * 0.36, 0.52)}
  <ellipse cx="${n(w / 2)}" cy="${n(h * 0.68)}" rx="${n(w * 0.6)}" ry="${n(h * 0.08)}" fill="#fff" opacity=".6" filter="url(#mf)"/>
  ${mound(w * 0.56, h * 0.98, w * 0.42, h * 0.34, 0.12)}${stone(cx + 40 * u, h * 0.66, 92 * u)}${stone(cx + 180 * u, h * 0.71, 46 * u)}
  ${mound(w * 0.1, h * 1.04, w * 0.42, h * 0.28, 0)}${mound(w * 0.96, h * 1.06, w * 0.34, h * 0.26, 0)}
  ${sprout(w * 0.2, h * 0.78, 1.1 * u)}${sprout(w * 0.27, h * 0.79, 0.7 * u)}${sprout(w * 0.87, h * 0.82, 0.9 * u)}
  ${times(18, () => `<circle cx="${n(r() * w)}" cy="${n(range(r, h * 0.2, h * 0.8))}" r="${n(range(r, 1.5, 4.5))}" fill="#fffbe0" opacity="${n(range(r, 0.4, 0.95))}"/>`)}
  ${weather(r, w, h, mood)}${grain(w, h, 0.26)}`
}
