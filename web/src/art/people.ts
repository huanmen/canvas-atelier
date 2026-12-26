/** 人物类画面：自然人像、动漫头像、角色设定 */
import type { Mood } from '../types'
import { blur, grain, linear, mix, n, pick, range, times, vignette, weather, type Rng } from './kit'
import { jiangnan } from './places'

export function portrait(r: Rng, w: number, h: number, mood: Mood[]) {
  const p = pick(r, [
    { bg: ['#b9c7b8', '#6f8677'], coat: '#d9c7a8', inner: '#f4efe6', hair: '#2c211d', skin: '#f3d3bd' },
    { bg: ['#d8cdbd', '#94806c'], coat: '#5b6d74', inner: '#ece7de', hair: '#33241c', skin: '#efcbb2' },
    { bg: ['#c2cfd4', '#6d8390'], coat: '#a9573f', inner: '#f3ece0', hair: '#1f1a1b', skin: '#f5d8c5' },
    { bg: ['#e2cdbf', '#a97d6b'], coat: '#efe6d8', inner: '#7e8f7a', hair: '#3b271d', skin: '#f0cdb4' },
  ])
  const shade = mix(p.skin, '#a85a45', 0.42)
  const coatD = mix(p.coat, '#1c1a20', 0.34)
  const coatL = mix(p.coat, '#ffffff', 0.3)
  const hairL = mix(p.hair, '#c08a62', 0.42)
  const s = h / 1000
  const cx = w / 2 + (w > h ? w * range(r, -0.1, 0.1) : 0)
  const tilt = range(r, -5, 5)

  const backdrop = mood.includes('jiangnan')
    ? `<g filter="url(#far)">${jiangnan(r, w, h, [], true)}</g><rect width="${w}" height="${h}" fill="${p.bg[0]}" opacity=".22"/>`
    : `<rect width="${w}" height="${h}" fill="url(#pbg)"/><g filter="url(#far)">${times(16, () => `<circle cx="${n(r() * w)}" cy="${n(r() * h * 0.8)}" r="${n(range(r, 24, 90))}" fill="${pick(r, ['#fff6de', p.bg[0], p.bg[1], '#fbe3b8'])}" opacity="${n(range(r, 0.25, 0.7))}"/>`)}</g>`

  const umbrella = mood.includes('umbrella')
    ? `<path d="M470 1000L452 60" stroke="#e9ecec" stroke-width="9"/><path d="M-10 330C40 60 250 -40 450 -40C660 -40 860 70 905 330C850 292 800 292 745 330C690 292 620 290 560 330C500 292 400 292 340 330C280 290 210 292 155 330C100 292 40 292 -10 330Z" fill="#fff" opacity=".26"/>
       <g fill="none" stroke="#fff" stroke-width="4" opacity=".8"><path d="M-10 330C40 60 250 -40 450 -40C660 -40 860 70 905 330"/><path d="M155 330C190 140 320 -10 450 -40M340 330C350 160 400 20 450 -40M560 330C555 160 500 20 450 -40M745 330C710 140 580 -10 450 -40" stroke-width="2.5"/><path d="M-10 330C40 292 100 292 155 330C210 292 280 290 340 330C400 292 500 292 560 330C620 290 690 292 745 330C800 292 850 292 905 330"/></g>`
    : ''

  return `<defs>${linear('pbg', [[0, p.bg[0]], [1, p.bg[1]]])}${blur('far', 15)}${blur('soft', 11)}${blur('mid', 4)}
    ${linear('skin', [[0, mix(p.skin, '#ffffff', 0.25)], [0.55, p.skin], [1, shade]], false)}
    ${linear('coat', [[0, coatL], [0.5, p.coat], [1, coatD]], false)}
    ${linear('hair', [[0, hairL], [0.35, p.hair], [1, mix(p.hair, '#000000', 0.35)]])}
    <clipPath id="face"><path d="M300 392C296 520 346 622 402 626C460 622 508 520 504 392C500 270 304 270 300 392Z"/></clipPath></defs>
  ${backdrop}
  <g transform="translate(${n(cx - 400 * s)} ${n(h - 1000 * s)}) scale(${n(s * 100) / 100})">
    ${umbrella}
    <g transform="rotate(${n(tilt)} 400 700)">
      <path d="M262 420C240 230 320 148 408 148C515 148 574 236 552 420C548 560 590 640 584 800L236 800C226 640 268 560 262 420Z" fill="url(#hair)"/>
    </g>
    <path d="M96 1010C104 850 190 792 338 744L466 744C616 792 700 850 712 1010Z" fill="url(#coat)"/>
    <path d="M340 560L336 748C360 830 440 830 468 748L462 560Z" fill="${mix(p.skin, shade, 0.45)}"/>
    <path d="M340 600C366 668 436 672 463 604L463 660C430 706 372 706 339 662Z" fill="${shade}" opacity=".6" filter="url(#mid)"/>
    <path d="M330 742C350 800 372 842 402 872C434 842 454 800 474 742L520 762L452 1010L348 1010L286 762Z" fill="${p.inner}"/>
    <path d="M330 738L250 776L292 912L402 1010L330 852Z" fill="${coatL}"/><path d="M474 738L556 776L512 912L402 1010L474 852Z" fill="${p.coat}"/>
    <path d="M292 912L402 1010M512 912L402 1010" stroke="${coatD}" stroke-width="3" opacity=".5"/>
    <g transform="rotate(${n(tilt)} 400 700)">
      <path d="M300 392C296 520 346 622 402 626C460 622 508 520 504 392C500 270 304 270 300 392Z" fill="url(#skin)"/>
      <g clip-path="url(#face)">
        <path d="M290 250H520V430C470 398 340 398 296 440Z" fill="${shade}" opacity=".5" filter="url(#soft)"/>
        <path d="M470 380C480 500 450 590 400 640L540 640V380Z" fill="${shade}" opacity=".55" filter="url(#soft)"/>
        <ellipse cx="338" cy="498" rx="34" ry="22" fill="#e0785f" opacity=".32" filter="url(#soft)"/><ellipse cx="466" cy="498" rx="30" ry="22" fill="#d8674f" opacity=".32" filter="url(#soft)"/>
      </g>
      <path d="M322 424C338 414 360 414 378 421M428 421C446 414 468 414 484 425" fill="none" stroke="${mix(p.hair, p.skin, 0.4)}" stroke-width="6" stroke-linecap="round" opacity=".7"/>
      <path d="M326 462C340 476 366 477 381 464M425 464C440 477 466 476 480 462" fill="none" stroke="#2a1a16" stroke-width="5" stroke-linecap="round"/>
      <path d="M332 468L324 477M343 474L338 484M356 476L354 487M474 468L482 477M463 474L468 484M450 476L452 487" stroke="#2a1a16" stroke-width="2.8" stroke-linecap="round" opacity=".85"/>
      <path d="M326 446C342 436 364 436 380 447M426 447C442 436 464 436 480 446" fill="none" stroke="${shade}" stroke-width="3" stroke-linecap="round" opacity=".6"/>
      <path d="M394 520C400 526 409 526 414 519" fill="none" stroke="${shade}" stroke-width="4.5" stroke-linecap="round" opacity=".8"/><path d="M401 452C405 478 408 494 406 506" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity=".28" filter="url(#mid)"/>
      <path d="M376 562C386 555 396 555 403 558C410 555 420 555 430 562C420 565 386 565 376 562Z" fill="#b8574f"/><path d="M376 562C388 579 418 579 430 562C418 566 388 566 376 562Z" fill="#d17a6e"/><path d="M368 558C371 562 373 563 377 562M438 558C435 562 433 563 429 562" fill="none" stroke="${shade}" stroke-width="3" stroke-linecap="round"/>
      <path d="M408 190C340 196 306 272 300 372C296 470 292 560 252 660C222 540 232 330 262 262C290 192 350 158 412 160Z" fill="url(#hair)"/>
      <path d="M404 188C476 200 502 280 506 372C510 480 520 560 562 660C590 540 584 330 552 262C522 192 460 158 398 160Z" fill="url(#hair)"/>
      <path d="M398 172C338 196 306 276 300 398C312 408 322 402 328 392C334 402 346 404 354 394C360 402 372 402 380 392C386 400 396 402 402 394C410 402 420 402 426 392C434 402 446 402 452 392C460 402 472 402 478 394C486 402 496 408 506 398C500 276 468 196 398 172Z" fill="url(#hair)"/>
      <path d="M340 388C344 330 362 250 392 200M366 390C370 330 384 260 398 204M414 390C414 330 408 260 404 204M440 390C438 330 424 250 410 200M468 390C462 330 440 250 416 196" fill="none" stroke="${hairL}" stroke-width="3" opacity=".45" stroke-linecap="round"/>
      <path d="M300 440C286 500 296 560 280 640M506 440C520 500 510 570 528 640" fill="none" stroke="${p.hair}" stroke-width="5" stroke-linecap="round"/>
      <g fill="none" stroke="${hairL}" stroke-width="3.5" opacity=".55" stroke-linecap="round"><path d="M390 176C320 204 284 300 280 420M372 172C300 206 262 310 262 440M428 176C500 210 530 300 534 420M450 178C520 220 550 320 552 440M284 460C280 520 270 580 258 620"/></g>
    </g>
  </g>
  ${weather(r, w, h, mood)}<rect width="${w}" height="${h}" fill="#ffd9a8" opacity=".1" style="mix-blend-mode:soft-light"/>${vignette(w, h, 0.3)}${grain(w, h, 0.3)}`
}

export function animeAvatar(r: Rng, w: number, h: number, mood: Mood[]) {
  const p = pick(r, [
    { bg: '#f4c9c4', dot: '#fbe6df', hair: '#4a5f8f', eye: '#d9853b', top: '#f7f3ea', tie: '#c4483e' },
    { bg: '#bcd9dc', dot: '#e3f1f0', hair: '#e2a65b', eye: '#3f8f84', top: '#36425c', tie: '#e8d9b0' },
    { bg: '#d6cdeb', dot: '#efe9f8', hair: '#3a3342', eye: '#8a5bc0', top: '#e9ecf2', tie: '#6a86c4' },
    { bg: '#f3dca6', dot: '#fbf0d2', hair: '#c96a63', eye: '#4d8a5a', top: '#f4efe6', tie: '#3f6a72' },
  ])
  const skin = '#ffe6d6'
  const hairD = mix(p.hair, '#1d1830', 0.34)
  const hairL = mix(p.hair, '#ffffff', 0.42)
  const eyeD = mix(p.eye, '#1a1024', 0.62)
  const s = Math.min(w, h) / 800
  const eye = (x: number, flip: number) => `<g transform="translate(${x} 452) scale(${flip} 1)">
    <path d="M-50 -4C-44 -50 38 -54 48 0C46 46 24 66 -2 66C-30 66 -48 40 -50 -4Z" fill="#fff"/>
    <ellipse cx="0" cy="8" rx="33" ry="50" fill="url(#iris)"/><ellipse cx="0" cy="4" rx="15" ry="25" fill="${eyeD}"/>
    <path d="M-24 34C-12 56 12 56 24 34C18 62 -18 62 -24 34Z" fill="${mix(p.eye, '#ffffff', 0.55)}" opacity=".9"/>
    <path d="M-56 4C-52 -56 36 -66 56 -2C40 -36 -30 -38 -56 4Z" fill="#2a1f30"/><path d="M50 -8L66 -20L55 6Z" fill="#2a1f30"/></g>
    <circle cx="${x - 13}" cy="432" r="11.5" fill="#fff"/><circle cx="${x + 14}" cy="478" r="6" fill="#fff"/>`
  return `<defs>${linear('iris', [[0, eyeD], [0.55, p.eye], [1, mix(p.eye, '#ffffff', 0.4)]])}${linear('ah', [[0, p.hair], [1, hairD]])}${blur('b', 9)}</defs>
  <rect width="${w}" height="${h}" fill="${p.bg}"/>
  <g transform="translate(${n(w / 2)} ${n(h / 2 - 20 * s)}) scale(${n(s * 100) / 100})"><circle r="352" fill="${p.dot}"/><circle r="380" fill="none" stroke="${p.dot}" stroke-width="5" stroke-dasharray="3 17" stroke-linecap="round"/></g>
  <g transform="translate(${n(w / 2 - 400 * s)} ${n(h - 800 * s)}) scale(${n(s * 1000) / 1000})">
    <path d="M206 420C150 170 290 82 404 82C530 82 654 180 596 420C602 560 648 640 626 740C560 720 540 700 520 660L282 660C260 700 240 722 176 740C152 640 200 560 206 420Z" fill="url(#ah)"/>
    <path d="M360 600V704H444V600Z" fill="#f3c5b0"/>
    <path d="M150 820C160 730 250 706 340 688C370 716 432 716 462 688C552 706 642 730 654 820Z" fill="${p.top}"/>
    <path d="M340 684L286 712L352 786L402 728L452 786L518 712L462 684L402 726Z" fill="${mix(p.top, '#5a6a8a', 0.2)}"/>
    <path d="M402 730L360 758L380 820H424L446 758Z" fill="${p.tie}"/><path d="M402 730L382 752L402 768L424 752Z" fill="${mix(p.tie, '#ffffff', 0.25)}"/>
    <path d="M238 420C236 540 310 640 402 656C494 640 568 540 566 420C566 250 238 250 238 420Z" fill="${skin}"/>
    <path d="M242 360C300 420 500 420 562 360L560 300H240Z" fill="#efb7a4" opacity=".55"/>
    <ellipse cx="284" cy="544" rx="34" ry="17" fill="#f58f84" opacity=".5" filter="url(#b)"/><ellipse cx="520" cy="544" rx="34" ry="17" fill="#f58f84" opacity=".5" filter="url(#b)"/>
    ${eye(320, -1)}${eye(484, 1)}
    <path d="M282 384C304 372 330 372 348 380M456 380C474 372 500 372 522 384" fill="none" stroke="${hairD}" stroke-width="6" stroke-linecap="round"/>
    <path d="M400 540L404 546" stroke="#d98d78" stroke-width="5" stroke-linecap="round"/>
    <path d="M378 584C392 600 414 600 428 582" fill="none" stroke="#a84a45" stroke-width="5.5" stroke-linecap="round"/>
    <path d="M404 96C270 96 206 200 214 372C220 420 214 500 196 566C236 540 254 480 258 424C286 404 300 362 306 318C312 356 326 384 340 402C364 372 380 336 384 300C396 344 420 382 452 404C464 372 468 344 466 314C484 356 516 398 548 420C552 484 572 542 610 566C590 500 588 420 590 372C598 200 540 96 404 96Z" fill="${p.hair}"/>
    <path d="M262 236C320 196 480 196 544 236C500 226 474 246 452 232C424 250 396 226 366 246C340 228 300 248 262 236Z" fill="${hairL}" opacity=".85"/>
    <path d="M384 300C378 340 362 374 340 402M466 314C468 344 464 372 452 404M306 318C300 362 286 404 258 424" fill="none" stroke="${hairD}" stroke-width="4" opacity=".6"/>
    <path d="M400 96C392 58 420 34 452 38C428 50 424 74 430 98Z" fill="${p.hair}"/>
    <g transform="translate(560 262) rotate(18)" fill="${p.tie}"><path d="M0 0C-34 -34 -52 -14 -46 12C-40 30 -14 18 0 0Z"/><path d="M0 0C34 -34 52 -14 46 12C40 30 14 18 0 0Z"/><circle r="10" fill="${mix(p.tie, '#ffffff', 0.35)}"/></g>
  </g>${weather(r, w, h, mood)}`
}

/** 斗笠旅人：正 / 侧 / 背三视图共用 */
function wanderer(view: 'front' | 'side' | 'back', c: { cloak: string; robe: string; trim: string; hat: string }) {
  const cd = mix(c.cloak, '#15131a', 0.35)
  const cl = mix(c.cloak, '#ffffff', 0.18)
  const hd = mix(c.hat, '#4a2d18', 0.4)
  const sword = `<g transform="rotate(${view === 'back' ? 28 : view === 'side' ? 58 : 24} 200 380)"><rect x="193" y="180" width="13" height="330" rx="5" fill="#2b2a30"/><rect x="191" y="126" width="17" height="58" rx="5" fill="${c.trim}"/><rect x="180" y="180" width="39" height="9" rx="4" fill="#c9a45c"/></g>`
  const hat = `<path d="M${view === 'side' ? '88 176' : '74 176'}C130 118 170 82 200 74C230 82 270 118 ${view === 'side' ? '318 184' : '326 176'}C262 206 138 206 74 176Z" fill="${c.hat}"/><path d="M200 74C230 82 270 118 326 176C284 198 240 200 206 198Z" fill="${hd}" opacity=".45"/><path d="M200 76L120 188M200 76L160 197M200 76L240 197M200 76L282 188" stroke="${hd}" stroke-width="2.4" opacity=".7"/>`
  const legs = `<path d="M160 560L152 700H186L196 580ZM240 560L248 700H214L204 580Z" fill="${mix(c.robe, '#1b1a20', 0.5)}"/><path d="M146 690H188V722H132C132 706 138 696 146 690ZM254 690H212V722H268C268 706 262 696 254 690Z" fill="#2d2622"/>`
  const head = view === 'back'
    ? `<path d="M160 180H240V236C220 252 180 252 160 236Z" fill="#26211f"/>`
    : `<path d="M160 176H240C242 226 224 254 200 258C176 254 158 226 160 176Z" fill="#eec7a8"/><path d="M158 176H242V200C214 212 186 212 158 200Z" fill="#8f5f49" opacity=".55"/><path d="M${view === 'side' ? 214 : 190} 236H${view === 'side' ? 228 : 210}" stroke="#9c5644" stroke-width="3.5" stroke-linecap="round"/><path d="M154 178C150 214 154 240 146 262C166 250 170 214 170 190Z" fill="#26211f"/>${view === 'front' ? '<path d="M246 178C250 214 246 240 254 262C234 250 230 214 230 190Z" fill="#26211f"/>' : ''}`
  return `${view !== 'back' ? sword : ''}${legs}
    <path d="M148 270C120 380 112 500 124 606H276C288 500 280 380 252 270Z" fill="${c.robe}"/>
    <path d="M200 268V606" stroke="${mix(c.robe, '#15131a', 0.4)}" stroke-width="3"/><rect x="134" y="400" width="132" height="24" fill="${c.trim}"/>
    ${head}
    ${view === 'back'
      ? `<path d="M140 250C96 340 78 480 86 640C130 620 160 652 200 634C240 652 270 620 314 640C322 480 304 340 260 250Z" fill="${c.cloak}"/><path d="M200 262V630M150 300C130 400 124 520 128 624M250 300C270 400 276 520 272 624" stroke="${cd}" stroke-width="4" fill="none" opacity=".6"/>`
      : `<path d="M150 246C104 320 78 440 74 590C104 600 124 580 142 594C150 480 166 370 196 286Z" fill="${c.cloak}"/><path d="M250 246C296 320 322 440 326 590C296 600 276 580 258 594C250 480 234 370 204 286Z" fill="${cd}"/>`}
    <path d="M142 250C168 284 232 284 258 250C266 272 262 292 252 304C222 322 178 322 148 304C138 292 134 272 142 250Z" fill="${cl}"/>
    ${hat}${view === 'back' ? sword : ''}`
}

export function character(r: Rng, w: number, h: number, mood: Mood[]) {
  const c = pick(r, [
    { cloak: '#2f5a5c', robe: '#d8cdb8', trim: '#b4472f', hat: '#d9b36c' },
    { cloak: '#8b3a34', robe: '#e2d9c8', trim: '#2f4a5a', hat: '#caa565' },
    { cloak: '#3b4467', robe: '#cfd3d2', trim: '#c98f3c', hat: '#bfa070' },
    { cloak: '#5b6b42', robe: '#e6dcc4', trim: '#6e3f2c', hat: '#dcbc7c' },
  ])
  const paper = '#efece4'
  const wide = w >= h
  const big = h / 830
  const small = wide ? h / 1180 : h / 1500
  const lx = wide ? w * 0.05 : w * 0.02
  const rx = wide ? lx + 400 * big + w * 0.01 : w * 0.56
  const swatch = [c.cloak, c.robe, c.trim, c.hat, '#26211f']
  const sw = Math.min(w, h) * 0.052
  const second = wide
    ? `<g transform="translate(${n(rx)} ${n(h * 0.09)}) scale(${n(small * 1000) / 1000})">${wanderer('side', c)}</g><g transform="translate(${n(rx + 330 * small)} ${n(h * 0.09)}) scale(${n(small * 1000) / 1000})">${wanderer('back', c)}</g>`
    : `<g transform="translate(${n(rx)} ${n(h * 0.06)}) scale(${n(small * 1000) / 1000})">${wanderer('side', c)}</g><g transform="translate(${n(rx)} ${n(h * 0.5)}) scale(${n(small * 1000) / 1000})">${wanderer('back', c)}</g>`
  const swX = wide ? rx + 60 * small : w * 0.06
  const swY = wide ? h * 0.82 : h * 0.91
  const bigS = wide ? big : Math.min(big, (w * 0.6) / 400)
  return `<rect width="${w}" height="${h}" fill="${paper}"/>
    <g stroke="#c9c3b5" stroke-width="1.5" opacity=".8">${times(6, (i) => `<path d="M0 ${n(h * (0.1 + i * 0.16))}H${w}" stroke-dasharray="${i % 2 ? '2 10' : 'none'}"/>`)}</g>
    <ellipse cx="${n(lx + 200 * bigS)}" cy="${n(h * 0.06 + 722 * bigS)}" rx="${n(130 * bigS)}" ry="${n(14 * bigS)}" fill="#8f8878" opacity=".4"/>
    <circle cx="${n(lx + 200 * bigS)}" cy="${n(h * 0.42)}" r="${n(190 * bigS)}" fill="${mix(c.cloak, paper, 0.78)}"/>
    <g transform="translate(${n(lx)} ${n(h * 0.06)}) scale(${n(bigS * 1000) / 1000})">${wanderer('front', c)}</g>
    ${second}
    ${swatch.map((color, i) => `<rect x="${n(swX + i * sw * 1.28)}" y="${n(swY)}" width="${n(sw)}" height="${n(sw)}" rx="${n(sw * 0.18)}" fill="${color}" stroke="#fff" stroke-width="3"/>`).join('')}
    ${weather(r, w, h, mood)}${grain(w, h, 0.22)}`
}
