/** 风景类画面：电影风景、水墨暗笔、动漫风景、江南示例图 */
import type { Mood } from '../types'
import { blur, glyph, grain, linear, mix, n, pick, radial, range, ridge, times, vignette, weather, type Rng } from './kit'

export function cinema(r: Rng, w: number, h: number, mood: Mood[]) {
  const p = pick(r, [
    { sky: ['#2f4858', '#c98d6b', '#f3cf9f'], near: '#14202a', sun: '#ffe9c2' },
    { sky: ['#5d7f8c', '#b9c9c2', '#efe6cf'], near: '#1c2f33', sun: '#fffbe8' },
    { sky: ['#3a3a5a', '#a86a78', '#f0b48c'], near: '#1b1a2c', sun: '#ffdcb0' },
    { sky: ['#1f3a44', '#6c9a94', '#dfe3c4'], near: '#0f2227', sun: '#fdf6d0' },
  ])
  const horizon = h * 0.66
  const sx = w * range(r, 0.3, 0.72)
  const sy = h * range(r, 0.3, 0.46)
  const layers = times(5, (i) => {
    const t = i / 4
    return `<path d="${ridge(r, w, horizon + 4, horizon - h * (0.1 - t * 0.085), h * (0.17 - t * 0.075), 0.8 + t * 0.9)}" fill="${mix(p.sky[1], p.near, 0.12 + t * 0.78)}"/><rect y="${n(horizon - h * 0.16)}" width="${w}" height="${n(h * 0.16)}" fill="url(#fog)" opacity="${n(0.75 - t * 0.55)}"/>`
  })
  const tree = (x: number, y: number, s: number) =>
    `<path d="M${n(x)} ${n(y - s)}L${n(x + s * 0.2)} ${n(y - s * 0.55)}H${n(x + s * 0.1)}L${n(x + s * 0.28)} ${n(y - s * 0.22)}H${n(x + s * 0.12)}L${n(x + s * 0.34)} ${n(y)}H${n(x - s * 0.34)}L${n(x - s * 0.12)} ${n(y - s * 0.22)}H${n(x - s * 0.28)}L${n(x - s * 0.1)} ${n(y - s * 0.55)}H${n(x - s * 0.2)}Z"/>`
  const side = r() > 0.5 ? 1 : -1
  const boatX = w * (side > 0 ? 0.36 : 0.62)
  return `<defs>${linear('sky', [[0, p.sky[0]], [0.62, p.sky[1]], [1, p.sky[2]]])}${linear('fog', [[0, p.sky[2], 0], [1, p.sky[2], 0.9]])}${radial('glow', [[0, p.sun, 0.95], [0.25, p.sun, 0.45], [1, p.sun, 0]])}${linear('water', [[0, p.sky[2]], [0.4, p.sky[1]], [1, p.sky[0]]])}${blur('wet', 7)}</defs>
  <rect width="${w}" height="${n(horizon + 2)}" fill="url(#sky)"/>
  <circle cx="${n(sx)}" cy="${n(sy)}" r="${n(h * 0.42)}" fill="url(#glow)"/><circle cx="${n(sx)}" cy="${n(sy)}" r="${n(h * 0.045)}" fill="${p.sun}"/>
  <g id="land">${layers}</g>
  <rect y="${n(horizon)}" width="${w}" height="${n(h - horizon)}" fill="url(#water)"/>
  <g opacity=".5" filter="url(#wet)" transform="translate(0 ${n(horizon * 2)}) scale(1 -1)"><use href="#land"/></g>
  <g stroke="${p.sun}" stroke-linecap="round">${times(34, () => {
    const y = range(r, horizon + 6, h)
    const spread = (y - horizon) * 0.8 + 14
    return `<path d="M${n(sx + range(r, -spread, spread))} ${n(y)}h${n(range(r, 10, 60))}" stroke-width="${n(range(r, 1, 3))}" opacity="${n(range(r, 0.2, 0.7))}"/>`
  })}</g>
  <g fill="${p.near}"><path d="M${n(boatX - 46)} ${n(h * 0.79)}C${n(boatX - 20)} ${n(h * 0.79 + 15)} ${n(boatX + 24)} ${n(h * 0.79 + 15)} ${n(boatX + 50)} ${n(h * 0.79 - 3)}L${n(boatX + 36)} ${n(h * 0.79 + 14)}H${n(boatX - 32)}Z"/><path d="M${n(boatX - 5)} ${n(h * 0.79 + 5)}v-30a7 7 0 1 1 10 0v30Z"/></g>
  <g fill="${mix(p.near, '#000000', 0.35)}"><path d="${ridge(r, w, h + 4, h * 0.985, h * 0.04, 1.4)}"/>${times(15, (i) => {
    const u = i / 14
    const x = side > 0 ? w * (1.02 - u * 0.42) : w * (-0.02 + u * 0.42)
    return tree(x, h, h * (0.46 - u * 0.36) * range(r, 0.7, 1.12))
  })}</g>
  ${weather(r, w, h, mood)}${vignette(w, h, 0.42)}${grain(w, h, 0.4)}`
}

export function ink(r: Rng, w: number, h: number, mood: Mood[]) {
  const tone = pick(r, ['#8e8b84', '#7f8786', '#948979'])
  const mx = w * range(r, 0.24, 0.76)
  const base = h * 0.7
  const amp = Math.min(h * 0.24, w * 0.2)
  const mist = (y: number, o: number) => `<ellipse cx="${n(w * range(r, 0.2, 0.8))}" cy="${n(y)}" rx="${n(w * 0.62)}" ry="${n(h * 0.06)}" fill="${mix(tone, '#ffffff', 0.35)}" opacity="${o}" filter="url(#mist)"/>`
  const bx = w * range(r, 0.3, 0.62)
  const by = h * 0.82
  const reedSide = mx > w / 2 ? 0 : 1
  return `<defs>${linear('paper', [[0, '#2c2d2e'], [0.5, mix(tone, '#2c2d2e', 0.25)], [1, '#3a3a3a']])}${blur('mist', 26)}${blur('halo', 30)}
    <filter id="brush" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".018 .03" numOctaves="4" seed="${Math.floor(r() * 90)}"/><feDisplacementMap in="SourceGraphic" scale="26" xChannelSelector="R" yChannelSelector="G"/></filter>
    ${linear('ink1', [[0, '#17181a'], [0.6, '#17181a', 0.75], [1, '#17181a', 0]])}${linear('ink2', [[0, '#303335', 0.95], [1, '#303335', 0]])}</defs>
  <rect width="${w}" height="${h}" fill="url(#paper)"/>
  <circle cx="${n(mx)}" cy="${n(h * 0.22)}" r="${n(h * 0.13)}" fill="#e9e3d3" opacity=".4" filter="url(#halo)"/><circle cx="${n(mx)}" cy="${n(h * 0.22)}" r="${n(h * 0.07)}" fill="#efe9da" opacity=".92"/>
  <g filter="url(#brush)"><path d="${ridge(r, w, base, base - h * 0.12, amp, 1.1)}" fill="url(#ink2)" opacity=".7"/></g>${mist(h * 0.55, 0.55)}
  <g filter="url(#brush)"><path d="${ridge(r, w, base + h * 0.02, base - h * 0.02, amp * 0.88, 1.5)}" fill="url(#ink1)"/></g>${mist(h * 0.68, 0.6)}
  <g filter="url(#brush)" stroke="#101112" stroke-linecap="round" fill="none">${times(7, () => `<path d="M${n(range(r, 0, w))} ${n(range(r, h * 0.76, h * 0.96))}h${n(range(r, w * 0.08, w * 0.3))}" stroke-width="${n(range(r, 1.5, 6))}" opacity="${n(range(r, 0.12, 0.4))}"/>`)}</g>
  <g transform="translate(${n(bx)} ${n(by)}) scale(${n((h / 900) * 100) / 100})"><path d="M-104 -10C-60 26 70 26 122 -20C88 40 -72 40 -104 -10Z" fill="#0e0f10"/><path d="M-34 6C-30 -36 26 -40 42 4Z" fill="#1c1d1e"/><path d="M62 2C64 -30 72 -46 83 -48C95 -46 102 -28 105 -4Z" fill="#0e0f10"/><circle cx="83" cy="-56" r="10" fill="#0e0f10"/><path d="M56 -57C68 -66 74 -73 83 -74C92 -73 98 -66 110 -57C96 -53 70 -53 56 -57Z" fill="#0e0f10"/><path d="M100 -34L156 60" stroke="#0e0f10" stroke-width="3.5"/></g>
  <g transform="translate(${reedSide ? w : 0} ${h}) scale(${reedSide ? -1 : 1} 1)" stroke="#0c0d0e" fill="none" stroke-linecap="round">${times(15, () => {
    const x = range(r, -10, w * 0.2)
    const t = range(r, h * 0.18, h * 0.5)
    return `<path d="M${n(x)} 10C${n(x + 8)} ${n(-t * 0.5)} ${n(x + 30)} ${n(-t * 0.85)} ${n(x + range(r, 50, 120))} ${n(-t)}" stroke-width="${n(range(r, 2, 7))}" opacity="${n(range(r, 0.5, 1))}"/>`
  })}</g>
  <g transform="translate(${n(w * (reedSide ? 0.07 : 0.88))} ${n(h * 0.09)})"><rect width="${n(h * 0.062)}" height="${n(h * 0.062)}" rx="5" fill="#a63a2b"/>${glyph('山', h * 0.007, h * 0.007, h * 0.048, '#f1e6d8')}</g>
  ${weather(r, w, h, mood.filter((m) => m !== 'night'))}${grain(w, h, 0.55)}`
}

export function animeScene(r: Rng, w: number, h: number, mood: Mood[]) {
  const night = mood.includes('night')
  const p = night
    ? { sky: ['#121c45', '#2f4b8a', '#7e8fc4'], cloud: '#8794c8', shade: '#4d5c9c', sea: '#24407a', grass: ['#2f5a5a', '#1c3b48'] }
    : pick(r, [
        { sky: ['#2f7fd0', '#79bdea', '#d8f0f4'], cloud: '#ffffff', shade: '#b8d3ea', sea: '#2f87b8', grass: ['#8cc152', '#3f8a4f'] },
        { sky: ['#4a69b8', '#f0a58f', '#ffe1b0'], cloud: '#fff1e2', shade: '#e6a9a4', sea: '#5c78b0', grass: ['#93a552', '#466a4b'] },
        { sky: ['#3a9ad0', '#9fdbe0', '#f4f7dc'], cloud: '#ffffff', shade: '#bfe0e4', sea: '#3aa0a8', grass: ['#a6cc5a', '#4b9a5c'] },
      ])
  const hz = h * 0.66
  const cloud = (cx: number, cy: number, s: number) => {
    const puffs = Array.from({ length: 17 }, () => {
      const a = r()
      return { x: cx + (a - 0.5) * s * 2.3, y: cy - Math.sin(a * 3.14) * s * range(r, 0.15, 0.95), q: s * range(r, 0.2, 0.42) }
    })
    return `<g fill="${p.shade}">${puffs.map((c) => `<circle cx="${n(c.x + s * 0.05)}" cy="${n(c.y + s * 0.09)}" r="${n(c.q)}"/>`).join('')}<ellipse cx="${n(cx)}" cy="${n(cy + s * 0.12)}" rx="${n(s * 1.45)}" ry="${n(s * 0.2)}"/></g><g fill="${p.cloud}">${puffs.map((c) => `<circle cx="${n(c.x)}" cy="${n(c.y - s * 0.03)}" r="${n(c.q * 0.93)}"/>`).join('')}</g>`
  }
  const hx = w * range(r, 0.62, 0.78)
  const u = h / 900
  const hill = `M0 ${h}V${n(h * 0.8)}C${n(w * 0.25)} ${n(h * 0.7)} ${n(w * 0.55)} ${n(h * 0.82)} ${w} ${n(h * 0.62)}V${h}Z`
  return `<defs>${linear('as', [[0, p.sky[0]], [0.6, p.sky[1]], [1, p.sky[2]]])}${linear('ag', [[0, p.grass[0]], [1, p.grass[1]]])}${linear('beam', [[0, '#ffe9a0', 0], [1, '#ffe9a0', 0.45]], false)}${linear('sea', [[0, mix(p.sea, '#ffffff', 0.45)], [1, p.sea]])}</defs>
  <rect width="${w}" height="${h}" fill="url(#as)"/>
  ${night ? times(90, () => `<circle cx="${n(r() * w)}" cy="${n(r() * hz * 0.85)}" r="${n(range(r, 0.8, 3))}" fill="#fff" opacity="${n(range(r, 0.4, 1))}"/>`) + `<circle cx="${n(w * 0.22)}" cy="${n(h * 0.18)}" r="${n(h * 0.06)}" fill="#fdf3cf"/>` : ''}
  ${cloud(w * range(r, 0.24, 0.42), hz - h * 0.03, h * 0.3)}${cloud(w * 0.88, hz - h * 0.01, h * 0.17)}
  <g fill="${p.cloud}" opacity=".75">${times(4, () => `<ellipse cx="${n(r() * w)}" cy="${n(range(r, h * 0.08, h * 0.26))}" rx="${n(range(r, 40, 130))}" ry="${n(range(r, 4, 9))}"/>`)}</g>
  <rect y="${n(hz)}" width="${w}" height="${n(h * 0.25)}" fill="url(#sea)"/><g stroke="#fff" stroke-linecap="round" opacity=".7">${times(22, () => `<path d="M${n(r() * w)} ${n(range(r, hz + 5, hz + h * 0.15))}h${n(range(r, 8, 46))}" stroke-width="2"/>`)}</g>
  <path d="${hill}" fill="url(#ag)"/>
  <path d="M${n(w * 0.34)} ${h}C${n(w * 0.46)} ${n(h * 0.86)} ${n(w * 0.6)} ${n(h * 0.84)} ${n(hx + 14 * u)} ${n(h * 0.7)}L${n(hx + 32 * u)} ${n(h * 0.7)}C${n(w * 0.68)} ${n(h * 0.86)} ${n(w * 0.56)} ${n(h * 0.9)} ${n(w * 0.52)} ${h}Z" fill="#f3e6c4" opacity="${night ? 0.35 : 0.9}"/>
  <g transform="translate(${n(hx)} ${n(h * 0.71)}) scale(${n(u * 100) / 100})"><path d="M-6 0L4 -210H50L62 0Z" fill="#fbf7ee"/><path d="M27 -210H50L62 0H30Z" fill="#cfd9e2"/><path d="M-2 -76L1 -124H55L58 -76Z" fill="#d6564a"/><rect x="6" y="-246" width="42" height="36" fill="${night ? '#ffe9a0' : '#5f87a6'}"/><path d="M-4 -246L27 -284L58 -246Z" fill="#d6564a"/>${night ? '<path d="M20 -230L-560 -330V-200Z" fill="url(#beam)"/>' : ''}</g>
  <g fill="none" stroke-linecap="round">${times(80, () => {
    const x = r() * w
    const y = range(r, h * 0.86, h * 1.02)
    const l = range(r, 14, 46)
    return `<path d="M${n(x)} ${n(y)}q${n(l * 0.1)} ${n(-l * 0.6)} ${n(l * 0.42)} ${n(-l)}" stroke="${mix(p.grass[0], r() > 0.5 ? '#ffffff' : '#1c4a3c', 0.28)}" stroke-width="3"/>`
  })}</g>
  ${times(20, () => `<circle cx="${n(r() * w)}" cy="${n(range(r, h * 0.86, h * 0.99))}" r="${n(range(r, 3, 6.5))}" fill="${pick(r, ['#fff', '#ffe07a', '#f59a9a'])}"/>`)}
  <g transform="translate(${n(w * 0.45)} ${n(h * 0.93)}) scale(${n(u * 100) / 100})"><path d="M-14 0L-9 -52H13L18 0Z" fill="#fff"/><path d="M-13 -20H17L22 6H-18Z" fill="#33507f"/><circle cx="2" cy="-68" r="17" fill="#3a2c33"/><path d="M-14 -66C-26 -48 -20 -36 -30 -26" stroke="#3a2c33" stroke-width="8" stroke-linecap="round" fill="none"/><ellipse cx="2" cy="-76" rx="29" ry="7" fill="#f1d58a"/><path d="M-13 -78C-12 -98 16 -98 17 -78Z" fill="#f1d58a"/></g>
  ${weather(r, w, h, mood.filter((m) => m !== 'night'))}`
}

/** 江南水巷：示例参考图，也作为人像的虚化背景 */
export function jiangnan(r: Rng, w: number, h: number, mood: Mood[], bare = false) {
  const water = h * 0.68
  const wall = ['#eceae3', '#e2e1da', '#d8d9d4']
  const house = (x: number, bw: number, bh: number, i: number) => {
    const y = water - bh
    const roof = '#3b4247'
    return `<rect x="${n(x)}" y="${n(y)}" width="${n(bw)}" height="${n(bh)}" fill="${wall[i % 3]}"/><path d="M${n(x)} ${n(y + bh)}V${n(y + bh * 0.8)}H${n(x + bw)}V${n(y + bh)}Z" fill="#b8bab4"/>
      <path d="M${n(x - 16)} ${n(y + 7)}C${n(x + bw * 0.1)} ${n(y - 8)} ${n(x + bw * 0.2)} ${n(y - 44)} ${n(x + bw * 0.5)} ${n(y - 48)}C${n(x + bw * 0.8)} ${n(y - 44)} ${n(x + bw * 0.9)} ${n(y - 8)} ${n(x + bw + 16)} ${n(y + 7)}Z" fill="${roof}"/><path d="M${n(x - 12)} ${n(y + 5)}H${n(x + bw + 12)}" stroke="#23282c" stroke-width="5"/>
      ${times(Math.max(1, Math.round(bw / 82)), (k) => `<rect x="${n(x + 20 + k * 74)}" y="${n(y + bh * 0.28)}" width="36" height="48" fill="#5a4a3e"/><path d="M${n(x + 38 + k * 74)} ${n(y + bh * 0.28)}v48M${n(x + 20 + k * 74)} ${n(y + bh * 0.28 + 24)}h36" stroke="#c9b48c" stroke-width="3"/>`)}
      ${i % 2 ? `<g fill="#b8442f"><ellipse cx="${n(x + bw - 14)}" cy="${n(y + 52)}" rx="10" ry="13"/><path d="M${n(x + bw - 15)} ${n(y + 8)}h2v32h-2z"/></g>` : ''}`
  }
  let x = -20
  let i = Math.floor(r() * 3)
  let houses = ''
  while (x < w) {
    const bw = range(r, 130, 240)
    houses += house(x, bw, h * range(r, 0.2, 0.36), i++)
    x += bw + range(r, 4, 22)
  }
  const bx = w * 0.5
  const span = Math.min(w * 0.36, h * 0.44)
  const deck = water - span * 0.62
  const bridge = `<path fill-rule="evenodd" d="M${n(bx - span * 1.35)} ${n(water + 6)}C${n(bx - span * 0.8)} ${n(water - 16)} ${n(bx - span * 0.5)} ${n(deck)} ${n(bx)} ${n(deck)}C${n(bx + span * 0.5)} ${n(deck)} ${n(bx + span * 0.8)} ${n(water - 16)} ${n(bx + span * 1.35)} ${n(water + 6)}ZM${n(bx - span * 0.44)} ${n(water + 6)}A${n(span * 0.44)} ${n(span * 0.44)} 0 0 1 ${n(bx + span * 0.44)} ${n(water + 6)}Z" fill="#9b9c94"/>
    <path d="M${n(bx - span * 1.28)} ${n(water - 12)}C${n(bx - span * 0.8)} ${n(water - 42)} ${n(bx - span * 0.5)} ${n(deck - 26)} ${n(bx)} ${n(deck - 26)}C${n(bx + span * 0.5)} ${n(deck - 26)} ${n(bx + span * 0.8)} ${n(water - 42)} ${n(bx + span * 1.28)} ${n(water - 12)}" fill="none" stroke="#c4c4bb" stroke-width="11"/><path d="M${n(bx - span * 0.47)} ${n(water + 4)}A${n(span * 0.47)} ${n(span * 0.47)} 0 0 1 ${n(bx + span * 0.47)} ${n(water + 4)}" fill="none" stroke="#7d7f78" stroke-width="9" stroke-dasharray="20 3"/>`
  const willow = times(24, () => {
    const vx = range(r, -10, w * 0.26)
    const l = range(r, h * 0.16, h * 0.46)
    return `<path d="M${n(vx)} -10C${n(vx + 14)} ${n(l * 0.4)} ${n(vx + 10)} ${n(l * 0.8)} ${n(vx + range(r, -6, 20))} ${n(l)}" stroke="${pick(r, ['#8fae6a', '#6f9458', '#a9c07c'])}" stroke-width="${n(range(r, 3, 7))}" stroke-dasharray="12 5" opacity=".85"/>`
  })
  return `<defs>${linear('jsky', [[0, '#b7c6c8'], [1, '#e8e7dd']])}${linear('jw', [[0, '#a9b9b4'], [1, '#5f7a78']])}${blur('jr', 5)}${blur('jm', 24)}</defs>
  <rect width="${w}" height="${h}" fill="url(#jsky)"/><path d="${ridge(r, w, water, water - h * 0.24, h * 0.14)}" fill="#9fb2b2" opacity=".7"/>
  <g id="town">${houses}<ellipse cx="${n(w / 2)}" cy="${n(water - h * 0.05)}" rx="${n(w * 0.6)}" ry="${n(h * 0.06)}" fill="#eef0ea" opacity=".55" filter="url(#jm)"/>${bridge}</g>
  <rect y="${n(water)}" width="${w}" height="${n(h - water)}" fill="url(#jw)"/>
  <g transform="translate(0 ${n(water * 2)}) scale(1 -1)" opacity=".48" filter="url(#jr)"><use href="#town"/></g>
  <g stroke="#f4f5ee" stroke-linecap="round" fill="none">${times(26, () => `<path d="M${n(r() * w)} ${n(range(r, water + 10, h))}h${n(range(r, 14, 90))}" stroke-width="${n(range(r, 1, 3))}" opacity="${n(range(r, 0.2, 0.6))}"/>`)}</g>
  <g fill="none" stroke-linecap="round">${willow}</g>
  ${bare ? '' : weather(r, w, h, mood) + vignette(w, h, 0.22) + grain(w, h, 0.3)}`
}
