import { memo, type ReactNode } from 'react'
import { cx } from '../../lib/format'
import type { Scene } from '../../types'

type Face = 'front' | 'side' | 'back' | 'happy' | 'angry' | 'sad' | 'wow' | 'sleep'
const LINE = { stroke: 'var(--ink-2)', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

/** 墨滴小人。x、y 是脚下中点；arms 是两只手伸向哪里，相对脚下中点 */
function Drop({ x, y, k = 1, face = 'front', arms = [[-23, -14], [23, -14]], children }: { x: number; y: number; k?: number; face?: Face; arms?: [number, number][]; children?: ReactNode }) {
  const eye = (cx: number) => (face === 'happy' || face === 'sleep'
    ? <path d={face === 'happy' ? `M${cx - 3} -23q3 -4 6 0` : `M${cx - 3} -24q3 3 6 0`} fill="none" {...LINE} />
    : <ellipse cx={cx} cy={-24} rx={face === 'wow' ? 2.8 : 2.1} ry={face === 'wow' ? 3.6 : 2.9} fill="var(--ink)" />)
  const mouth = { front: 'M-3 -17q3 3 6 0', side: 'M5 -17q2.5 2 5 0', back: '', happy: 'M-4 -18q4 6 8 0', angry: 'M-3 -15q3 -3 6 0', sad: 'M-3 -14q3 -4 6 0', wow: 'M-1.6 -15a1.6 2 0 1 0 3.2 0a1.6 2 0 1 0 -3.2 0', sleep: 'M-2 -16h4' }[face]
  return (
    <g transform={`translate(${x} ${y}) scale(${k})`}>
      <path d="M-7 0v-4M7 0v-4" {...LINE} strokeWidth={3} />
      {face !== 'side' && arms.map(([ax, ay], i) => <path key={i} d={`M${ax < 0 ? -15 : 15} -16Q${(ax + (ax < 0 ? -15 : 15)) / 2} ${Math.max(ay, -16) + 3} ${ax} ${ay}`} fill="none" {...LINE} strokeWidth={3} />)}
      <path d="M0 -50C5 -41 18 -35 18 -19C18 -8 10 -3 0 -3S-18 -8 -18 -19C-18 -35 -5 -41 0 -50Z" fill="var(--raised)" {...LINE} />
      {face !== 'back' && (face === 'side' ? eye(9) : <>{eye(-7)}{eye(7)}</>)}
      {face !== 'back' && <>{face !== 'side' && <circle cx={-11.5} cy={-17.5} r={2.6} fill="var(--seal)" opacity={0.28} />}<circle cx={face === 'side' ? 3.5 : 11.5} cy={-17.5} r={2.6} fill="var(--seal)" opacity={0.28} /></>}
      {face === 'angry' && <path d="M-11 -30l6 2M11 -30l-6 2" {...LINE} />}
      {face === 'sad' && <path d="M9 -19q3 4 0 6q-3 -2 0 -6" fill="var(--queue)" opacity={0.6} />}
      {mouth && <path d={mouth} fill={face === 'happy' ? 'var(--seal)' : 'none'} fillOpacity={0.5} {...LINE} strokeWidth={1.7} />}
      {children}
    </g>
  )
}

/** 笔，尖端在原点，向右上伸 */
const Brush = ({ x, y, tilt = 0, tip = 'var(--accent)' }: { x: number; y: number; tilt?: number; tip?: string }) => (
  <g transform={`translate(${x} ${y}) rotate(${tilt})`}>
    <path d="M0 0C-1 -5 1 -9 4 -11L9 -7C8 -3 5 0 0 0Z" fill={tip} />
    <path d="M4.5 -11.5L9.5 -7.5L27 -29L22 -33Z" fill="var(--wake)" {...LINE} strokeWidth={1.6} />
  </g>
)
const Paper = ({ x, y, w, h, children }: { x: number; y: number; w: number; h: number; children?: ReactNode }) => (
  <g>
    <rect x={x} y={y} width={w} height={h} rx={4} fill="var(--raised)" {...LINE} />
    {children}
  </g>
)

const SCENES: Record<Scene, ReactNode> = {
  draw: <>
    <Paper x={84} y={26} w={52} h={62} />
    <path className="mascot-draw" d="M94 72c6 -22 12 -22 16 -8s10 10 16 -14" fill="none" stroke="var(--accent)" strokeWidth={4} strokeLinecap="round" />
    <Drop x={52} y={104} arms={[[-22, -10], [27, -30]]} /><g className="mascot-tool"><Brush x={92} y={66} tilt={-78} /></g>
  </>,
  restyle: <>
    <Paper x={80} y={30} w={58} h={56} />
    <path d="M82 84V34a2 2 0 0 1 2 -2H109V84Z" fill="var(--line)" /><path d="M109 32h25a2 2 0 0 1 2 2V84H109Z" fill="var(--accent)" opacity={0.35} />
    <circle cx={109} cy={52} r={9} fill="var(--raised)" {...LINE} /><path d="M109 43a9 9 0 0 1 0 18Z" fill="var(--seal)" opacity={0.7} /><path d="M88 80q21 -18 42 0" fill="none" {...LINE} />
    <Drop x={48} y={104} arms={[[-22, -10], [27, -32]]} /><g className="mascot-tool"><Brush x={86} y={70} tilt={-84} tip="var(--seal)" /></g>
  </>,
  edit: <>
    <Paper x={80} y={28} w={58} h={60} />
    <circle cx={98} cy={50} r={8} fill="var(--line)" /><path d="M86 82l14 -14 10 8 10 -12 12 18Z" fill="var(--line)" />
    <rect className="mascot-ants" x={111} y={38} width={19} height={19} rx={3} fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth={2} strokeDasharray="4 3" />
    <Drop x={48} y={104} arms={[[-22, -10], [27, -30]]} /><g className="mascot-tool"><Brush x={112} y={56} tilt={-100} /></g>
  </>,
  pose: <>
    <g fill="none" stroke="var(--accent)" strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round"><circle cx={112} cy={36} r={7} fill="var(--accent-soft)" /><path d="M112 43V70M112 52L95 38M112 52L129 38M112 70L101 94M112 70L123 94" /></g>
    <g fill="var(--seal)">{[[112, 52], [95, 38], [129, 38], [112, 70], [101, 94], [123, 94]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r={2.8} />)}</g>
    <Drop x={50} y={104} face="happy" arms={[[-25, -44], [25, -44]]} />
  </>,
  line: <>
    <Paper x={78} y={28} w={62} h={60} />
    <path className="mascot-draw" d="M88 76V54L108 40L128 54V76ZM102 76V63H114V76" fill="none" {...LINE} />
    <path d="M88 54L108 40L128 54Z" fill="var(--seal)" opacity={0.35} />
    <Drop x={46} y={104} arms={[[-22, -10], [27, -28]]} /><g className="mascot-tool"><Brush x={86} y={74} tilt={-84} /></g>
  </>,
  turnaround: <>
    <path d="M14 104H146" stroke="var(--line-strong)" strokeWidth={2} strokeLinecap="round" />
    <Drop x={36} y={103} k={0.92} /><Drop x={80} y={103} k={0.92} face="side" /><Drop x={124} y={103} k={0.92} face="back" />
    <g className="mascot-tool" fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><path d="M50 40Q80 24 110 40M104 32L111 40L101 43" /></g>
  </>,
  faces: <>{(['happy', 'angry', 'sad', 'wow', 'sleep', 'front'] as Face[]).map((f, i) => (
    <g key={f}><rect x={16 + (i % 3) * 44} y={12 + Math.floor(i / 3) * 50} width={40} height={46} rx={6} fill="var(--accent-soft)" opacity={i % 2 ? 0.45 : 1} /><Drop x={36 + (i % 3) * 44} y={54 + Math.floor(i / 3) * 50} k={0.72} face={f} arms={[]} /></g>
  ))}</>,
  comic: <>
    {[[14, 12, 62, 46], [82, 12, 64, 46], [14, 64, 78, 44], [98, 64, 48, 44]].map(([x, y, w, h]) => <rect key={`${x}${y}`} x={x} y={y} width={w} height={h} rx={3} fill="var(--raised)" {...LINE} />)}
    <Drop x={36} y={56} k={0.62} arms={[]} /><path d="M56 20h12a4 4 0 0 1 4 4v6a4 4 0 0 1 -4 4h-7l-5 4v-4a4 4 0 0 1 -3 -4v-6a4 4 0 0 1 3 -4Z" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth={1.6} />
    <Drop x={114} y={56} k={0.66} face="wow" arms={[]} /><Drop x={52} y={106} k={0.66} face="happy" arms={[[-24, -36], [24, -36]]} /><Drop x={122} y={106} k={0.62} face="sleep" arms={[]} />
  </>,
  upscale: <>
    <Paper x={90} y={60} w={28} h={28} /><path d="M94 84l8 -10 6 6 6 -8v12Z" fill="var(--line-strong)" />
    <rect className="mascot-ants" x={84} y={22} width={62} height={72} rx={5} fill="none" stroke="var(--accent)" strokeWidth={2} strokeDasharray="5 4" />
    <path className="mascot-tool" d="M118 56L136 34M126 33H137V44" fill="none" stroke="var(--accent)" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
    <Drop x={46} y={104} arms={[[-22, -10], [28, -26]]}><g transform="translate(34 -34)"><circle r={10} fill="var(--accent-soft)" {...LINE} /><path d="M-7 7L-12 13" {...LINE} strokeWidth={3.5} /></g></Drop>
  </>,
  cutout: <>
    <g className="mascot-ants" fill="none" stroke="var(--accent)" strokeWidth={2} strokeDasharray="5 4"><path d="M114 22C122 36 142 44 142 68C142 86 130 94 114 94S86 86 86 68C86 44 106 36 114 22Z" /></g>
    <Drop x={114} y={90} k={1.08} face="happy" arms={[]} />
    <g transform="translate(48 62)"><g className="mascot-tool" fill="none" {...LINE} strokeWidth={2.5}><circle cx={-15} cy={-10} r={6} /><circle cx={-15} cy={10} r={6} /><path d="M-10 -7L24 12M-10 7L24 -12" stroke="var(--accent)" /></g></g>
  </>,
  poster: <>
    <Paper x={54} y={12} w={52} h={66}><rect x={62} y={20} width={36} height={8} rx={2} fill="var(--seal)" opacity={0.8} /><circle cx={80} cy={47} r={11} fill="var(--accent)" opacity={0.4} /><path d="M64 66h32M70 72h20" stroke="var(--line-strong)" strokeWidth={2.5} strokeLinecap="round" /></Paper>
    <Drop x={36} y={108} face="happy" arms={[[-20, -10], [22, -40]]} /><Drop x={124} y={108} face="happy" arms={[[-22, -40], [20, -10]]} />
  </>,
  product: <>
    <ellipse cx={108} cy={98} rx={36} ry={7} fill="var(--line)" /><path d="M82 60L108 48L134 60V88L108 100L82 88Z" fill="var(--wake-soft)" {...LINE} /><path d="M82 60L108 72L134 60M108 72V100" fill="none" {...LINE} /><path d="M95 54L121 66V76" fill="none" stroke="var(--seal)" strokeWidth={3.5} />
    <g className="mascot-tool"><path d="M136 22l2.5 6 6 2.5 -6 2.5 -2.5 6 -2.5 -6 -6 -2.5 6 -2.5Z" fill="var(--wake)" /></g>
    <Drop x={46} y={104} face="happy" arms={[[-22, -10], [27, -28]]} />
  </>,
  photo: <>
    <Drop x={112} y={104} k={0.94} face="happy" arms={[[-22, -40], [22, -12]]} />
    <Drop x={48} y={104} arms={[[-12, -22], [20, -22]]}><g transform="translate(4 -22)"><rect x={-15} y={-10} width={30} height={20} rx={4} fill="var(--accent)" {...LINE} /><path d="M-7 -10l3 -5h8l3 5" fill="var(--accent)" {...LINE} /><circle r={6} fill="var(--raised)" {...LINE} /></g></Drop>
    <path className="mascot-tool" d="M76 40l8 -8M74 52h11M70 34v-10" stroke="var(--wake)" strokeWidth={3} strokeLinecap="round" />
  </>,
  scenery: <>
    <circle className="mascot-tool" cx={116} cy={30} r={11} fill="var(--wake)" opacity={0.75} />
    <path d="M60 98L94 44L114 74L124 60L148 98Z" fill="var(--accent)" opacity={0.3} /><path d="M94 44L104 59L96 63L90 58L84 60Z" fill="var(--raised)" /><path d="M60 98L94 44L114 74L124 60L148 98Z" fill="none" {...LINE} />
    <path d="M10 104H150" stroke="var(--line-strong)" strokeWidth={2} strokeLinecap="round" /><Drop x={38} y={104} face="happy" arms={[[-20, -10], [24, -38]]} />
  </>,
  anime: <>
    <Drop x={80} y={106} k={1.5} face="happy" arms={[[-22, -10], [25, -34]]}><path d="M-15 -36L-19 -50L-7 -43M15 -36L19 -50L7 -43" fill="var(--accent-soft)" {...LINE} /><path d="M-6 -6L0 -9L6 -6L4 -2H-4Z" fill="var(--seal)" /></Drop>
    <g className="mascot-tool" fill="var(--wake)"><path d="M126 34l3.5 8 8.5 3.5 -8.5 3.5 -3.5 8 -3.5 -8 -8.5 -3.5 8.5 -3.5Z" /><path d="M34 38l2.2 5 5 2.2 -5 2.2 -2.2 5 -2.2 -5 -5 -2.2 5 -2.2Z" opacity={0.7} /></g>
  </>,
}

/** 还没有成图时，由小人演示这张卡要做的事。画的时候会动起来 */
export const Mascot = memo(function Mascot({ scene, busy, className }: { scene: Scene; busy?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 160 120" aria-hidden data-mascot={scene} className={cx(busy && 'mascot-busy', className)}>
      {SCENES[scene]}
    </svg>
  )
})
