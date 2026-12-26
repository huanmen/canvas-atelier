import type { CanvasDoc, CanvasNode, Edge, Viewport } from '../types'

export const NODE_WIDTH: Record<CanvasNode['type'], number> = { text: 264, ref: 248, gen: 348 }
/** 尚未量到真实高度时的估计值 */
export const NODE_HEIGHT: Record<CanvasNode['type'], number> = { text: 208, ref: 306, gen: 690 }
/** 连线端口距卡片顶部的距离 */
export const PORT_Y = 24
/** 多步流程横着排得很长，要能整条看全 */
export const MIN_ZOOM = 0.2
/** 再小就看不清卡片上的字了 */
export const READ_ZOOM = 0.4
export const MAX_ZOOM = 1.8

export interface Rect { x: number; y: number; w: number; h: number }
export interface Insets { left: number; right: number; top: number; bottom: number }

/** 卡片实际高度由 ResizeObserver 写入，不进全局状态，避免无谓重渲染 */
export const measured = new Map<string, number>()

export const nodeRect = (n: CanvasNode): Rect => ({ x: n.x, y: n.y, w: NODE_WIDTH[n.type], h: measured.get(n.id) ?? NODE_HEIGHT[n.type] })
export const outPort = (n: CanvasNode) => ({ x: n.x + NODE_WIDTH[n.type], y: n.y + PORT_Y })
export const inPort = (n: CanvasNode) => ({ x: n.x, y: n.y + PORT_Y })

export const clampZoom = (k: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k))

export function bounds(nodes: CanvasNode[]): Rect | null {
  if (!nodes.length) return null
  const r = nodes.map(nodeRect)
  const x = Math.min(...r.map((v) => v.x))
  const y = Math.min(...r.map((v) => v.y))
  return { x, y, w: Math.max(...r.map((v) => v.x + v.w)) - x, h: Math.max(...r.map((v) => v.y + v.h)) - y }
}

export function fitView(nodes: CanvasNode[], size: { w: number; h: number }, inset: Insets): Viewport {
  const freeW = Math.max(120, size.w - inset.left - inset.right)
  const freeH = Math.max(120, size.h - inset.top - inset.bottom)
  const b = bounds(nodes)
  if (!b) return { x: inset.left + freeW / 2, y: inset.top + freeH / 2, k: 1 }
  const k = Math.min(1, clampZoom(Math.min(freeW / b.w, freeH / b.h)))
  return { k, x: inset.left + (freeW - b.w * k) / 2 - b.x * k, y: inset.top + Math.max(0, (freeH - b.h * k) / 2) - b.y * k }
}

export const zoomAt = (v: Viewport, px: number, py: number, k: number): Viewport => {
  const next = clampZoom(k)
  return { k: next, x: px - ((px - v.x) / v.k) * next, y: py - ((py - v.y) / v.k) * next }
}

/** 柔和贝塞尔：控制点随距离伸缩，回连时也不打结 */
export function curve(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = Math.max(48, Math.min(220, Math.abs(b.x - a.x) * 0.5 + (b.x < a.x ? 60 : 0)))
  return `M${a.x} ${a.y}C${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`
}

/** 在目标点附近找一块不压住别的卡片的空位，w、h 是要放下的范围 */
export function findSpot(nodes: CanvasNode[], { w, h }: { w: number; h: number }, cx: number, cy: number) {
  const gap = 32
  const taken = nodes.map(nodeRect)
  const free = (x: number, y: number) => taken.every((r) => x + w + gap <= r.x || x >= r.x + r.w + gap || y + h + gap <= r.y || y >= r.y + r.h + gap)
  const ox = cx - w / 2
  const oy = cy - h / 2
  for (let ring = 0; ring < 40; ring++) {
    const steps = ring === 0 ? 1 : ring * 8
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2
      const x = ox + Math.cos(a) * ring * 60
      const y = oy + Math.sin(a) * ring * 60
      if (free(x, y)) return { x: Math.round(x), y: Math.round(y) }
    }
  }
  // 附近都占满了，放到所有卡片的下方
  const b = bounds(nodes)!
  return { x: Math.round(b.x), y: Math.round(b.y + b.h + gap * 2) }
}

// ---- 连线走法 ----
export interface Route { d: string; mid: { x: number; y: number } }
type Point = { x: number; y: number }
const CLEAR = 10
const inside = (r: Rect, p: Point) => p.x > r.x - CLEAR && p.x < r.x + r.w + CLEAR && p.y > r.y - CLEAR && p.y < r.y + r.h + CLEAR
/** 一段横线或竖线碰不碰得到卡片 */
const crosses = (r: Rect, a: Point, b: Point) =>
  Math.max(a.x, b.x) > r.x - CLEAR && Math.min(a.x, b.x) < r.x + r.w + CLEAR && Math.max(a.y, b.y) > r.y - CLEAR && Math.min(a.y, b.y) < r.y + r.h + CLEAR

/** 把折线画成圆角 */
function rounded(points: Point[]) {
  const p = points.filter((v, i) => i === 0 || Math.abs(v.x - points[i - 1].x) + Math.abs(v.y - points[i - 1].y) > 0.5)
  let d = `M${p[0].x} ${p[0].y}`
  for (let i = 1; i < p.length - 1; i++) {
    const [a, b, c] = [p[i - 1], p[i], p[i + 1]]
    const before = Math.hypot(b.x - a.x, b.y - a.y)
    const after = Math.hypot(c.x - b.x, c.y - b.y)
    const r = Math.min(18, before / 2, after / 2)
    d += `L${b.x + ((a.x - b.x) / before) * r} ${b.y + ((a.y - b.y) / before) * r}Q${b.x} ${b.y} ${b.x + ((c.x - b.x) / after) * r} ${b.y + ((c.y - b.y) / after) * r}`
  }
  const end = p[p.length - 1]
  return `${d}L${end.x} ${end.y}`
}

/** 从 a 到 b 的连线。直接过去会被卡片挡住时，从卡片之间的空当绕。walls 是所有卡片，nudge 让并排的线错开 */
export function route(a: Point, b: Point, walls: Rect[], nudge = 0): Route {
  const dx = Math.max(48, Math.min(220, Math.abs(b.x - a.x) * 0.5))
  if (b.x > a.x + 24) {
    let clear = true
    for (let i = 1; i < 24 && clear; i++) {
      const t = i / 24
      const u = 1 - t
      const at = { x: u * u * u * a.x + 3 * u * u * t * (a.x + dx) + 3 * u * t * t * (b.x - dx) + t * t * t * b.x, y: u * u * u * a.y + 3 * u * u * t * a.y + 3 * u * t * t * b.y + t * t * t * b.y }
      // 两端紧挨着自己的卡片，不算挡住
      if (at.x > a.x + CLEAR && at.x < b.x - CLEAR && walls.some((r) => inside(r, at))) clear = false
    }
    if (clear) return { d: curve(a, b), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }
  const outs = [28, 52].map((v) => a.x + v + nudge)
  const ins = [28, 52].map((v) => b.x - v - nudge)
  const lanes = [(a.y + b.y) / 2, ...walls.flatMap((r) => [r.y - 26 - nudge, r.y + r.h + 26 + nudge])]
  let best: Point[] = []
  let least = Infinity
  for (const y of lanes)
    for (const x1 of outs)
      for (const x2 of ins) {
        const p = [a, { x: x1, y: a.y }, { x: x1, y }, { x: x2, y }, { x: x2, y: b.y }, b]
        let cost = Math.abs(a.y - y) + Math.abs(y - b.y) + Math.abs(x2 - x1) + (x1 - a.x) + (b.x - x2)
        for (let i = 0; i < 5 && cost < least; i++) {
          // 头尾两小段贴着自己的卡片
          const from = i === 0 ? { x: a.x + CLEAR + 1, y: a.y } : p[i]
          const to = i === 4 ? { x: b.x - CLEAR - 1, y: b.y } : p[i + 1]
          for (const r of walls) if (crosses(r, from, to)) cost += 4000
        }
        if (cost < least) [least, best] = [cost, p]
      }
  return { d: rounded(best), mid: { x: (best[2].x + best[3].x) / 2, y: best[2].y } }
}

// ---- 整理排版 ----
const GAP_X = 128
const GAP_Y = 56
/** 长连线经过中间几列时，在那一列里给它留的空当 */
const LANE = 20

/** 满足上下顺序和间距的前提下，让每一格尽量靠近想去的位置（保序回归） */
function settle(want: number[], heights: number[]) {
  const offset: number[] = []
  heights.reduce((sum, h, i) => ((offset[i] = sum), sum + h + GAP_Y), 0)
  const blocks: { sum: number; n: number }[] = []
  for (const [i, w] of want.entries()) {
    blocks.push({ sum: w - offset[i], n: 1 })
    while (blocks.length > 1 && blocks.at(-2)!.sum / blocks.at(-2)!.n > blocks.at(-1)!.sum / blocks.at(-1)!.n) {
      const last = blocks.pop()!
      const prev = blocks.at(-1)!
      prev.sum += last.sum
      prev.n += last.n
    }
  }
  return blocks.flatMap((b) => Array<number>(b.n).fill(b.sum / b.n)).map((v, i) => v + offset[i])
}

/** 连在一起的一组卡片：来源在左、成图在右，连线不从卡片底下穿过 */
function arrangeLinked(nodes: CanvasNode[], links: Edge[]) {
  // 去掉往回连的线（输出结果又接回同一张卡），剩下的才能分先后
  const forward: Edge[] = []
  const state = new Map<string, 1 | 2>()
  const visit = (id: string) => {
    state.set(id, 1)
    for (const e of links.filter((l) => l.from === id)) {
      if (state.get(e.to) === 1) continue
      forward.push(e)
      if (!state.has(e.to)) visit(e.to)
    }
    state.set(id, 2)
  }
  const fed = new Set(links.map((e) => e.to))
  const byX = [...nodes].sort((a, b) => a.x - b.x)
  for (const n of [...byX.filter((v) => !fed.has(v.id)), ...byX.filter((v) => v.type === 'gen'), ...byX]) if (!state.has(n.id)) visit(n.id)

  const layer = new Map<string, number>()
  const depth = (id: string): number => {
    if (!layer.has(id)) layer.set(id, Math.max(0, ...forward.filter((e) => e.to === id).map((e) => depth(e.from) + 1)))
    return layer.get(id)!
  }
  nodes.forEach((n) => depth(n.id))
  // 没有上游的卡片紧挨着放在用它的卡片左边
  for (const n of nodes) {
    const next = forward.filter((e) => e.from === n.id)
    if (next.length && !forward.some((e) => e.to === n.id)) layer.set(n.id, Math.min(...next.map((e) => layer.get(e.to)!)) - 1)
  }

  interface Cell { id: string; h: number; w: number; y: number; up: string[]; down: string[] }
  const cells = new Map<string, Cell>()
  const cols: Cell[][] = []
  const add = (id: string, col: number, h: number, w: number, y: number) => {
    const cell: Cell = { id, h, w, y, up: [], down: [] }
    cells.set(id, cell)
    ;(cols[col] ??= []).push(cell)
  }
  for (const n of nodes) {
    const r = nodeRect(n)
    add(n.id, layer.get(n.id)!, r.h, r.w, n.y)
  }
  for (const e of forward) {
    let from = e.from
    for (let c = layer.get(e.from)! + 1; c < layer.get(e.to)!; c++) {
      const id = `${e.id}~${c}`
      add(id, c, LANE, 0, cells.get(e.from)!.y)
      cells.get(from)!.down.push(id)
      cells.get(id)!.up.push(from)
      from = id
    }
    cells.get(from)!.down.push(e.to)
    cells.get(e.to)!.up.push(from)
  }
  for (const col of cols) col.sort((a, b) => a.y - b.y)
  const place = new Map<string, number>()
  const index = () => cols.forEach((col) => col.forEach((c, i) => place.set(c.id, i / Math.max(1, col.length - 1 || 1))))
  const mean = (ids: string[], of: (id: string) => number) => ids.reduce((s, id) => s + of(id), 0) / ids.length
  for (let pass = 0; pass < 6; pass++) {
    index()
    for (const col of pass % 2 ? cols.toReversed() : cols) {
      const key = new Map(col.map((c) => { const near = pass % 2 ? c.down : c.up; return [c.id, near.length ? mean(near, (id) => place.get(id)!) : place.get(c.id)!] }))
      col.sort((a, b) => key.get(a.id)! - key.get(b.id)!)
      col.forEach((c, i) => place.set(c.id, i / Math.max(1, col.length - 1)))
    }
  }
  for (const col of cols) settle(col.map(() => 0), col.map((c) => c.h)).forEach((y, i) => (col[i].y = y))
  for (let pass = 0; pass < 8; pass++)
    for (const col of pass % 2 ? cols.toReversed() : cols) {
      const want = col.map((c) => { const near = pass % 2 ? (c.down.length ? c.down : c.up) : (c.up.length ? c.up : c.down); return near.length ? mean(near, (id) => cells.get(id)!.y) : c.y })
      settle(want, col.map((c) => c.h)).forEach((y, i) => (col[i].y = y))
    }
  const real = [...cells.values()].filter((c) => c.w)
  const top = Math.min(...real.map((c) => c.y))
  const out: Record<string, Point> = {}
  let x = 0
  for (const col of cols) {
    const w = Math.max(...col.map((c) => c.w))
    for (const c of col) if (c.w) out[c.id] = { x, y: Math.round(c.y - top) }
    x += w + GAP_X
  }
  return { at: out, w: x - GAP_X, h: Math.max(...real.map((c) => c.y + c.h)) - top }
}

/** 每一组连在一起的卡片各排各的，再从左到右、从上到下摆开 */
export function arrange(doc: Pick<CanvasDoc, 'nodes' | 'edges'>): Record<string, Point> {
  const ids = new Set(doc.nodes.map((n) => n.id))
  const links = doc.edges.filter((e) => ids.has(e.from) && ids.has(e.to))
  const root = new Map(doc.nodes.map((n) => [n.id, n.id]))
  const find = (id: string): string => (root.get(id) === id ? id : find(root.get(id)!))
  for (const e of links) root.set(find(e.from), find(e.to))
  const parts = new Map<string, CanvasNode[]>()
  for (const n of doc.nodes) parts.set(find(n.id), [...(parts.get(find(n.id)) ?? []), n])
  const blocks = [...parts.values()]
    // 有连线的在前，单张的在后；同类里照原来的上下左右
    .sort((a, b) => Number(b.length > 1) - Number(a.length > 1) || Math.min(...a.map((n) => n.y)) - Math.min(...b.map((n) => n.y)) || a[0].x - b[0].x)
    .map((part) => arrangeLinked(part, links.filter((e) => part.some((n) => n.id === e.from))))
  const area = blocks.reduce((s, b) => s + (b.w + GAP_X) * (b.h + GAP_Y * 2), 0)
  const width = Math.max(...blocks.map((b) => b.w), Math.sqrt(area * 1.9))
  const out: Record<string, Point> = {}
  let [x, y, tall] = [0, 0, 0]
  for (const b of blocks) {
    if (x > 0 && x + b.w > width) [x, y, tall] = [0, y + tall + GAP_Y * 2, 0]
    for (const [id, p] of Object.entries(b.at)) out[id] = { x: x + p.x, y: y + p.y }
    x += b.w + GAP_X
    tall = Math.max(tall, b.h)
  }
  return out
}

const isTool = (n: CanvasNode) => n.type === 'gen' && !!n.tool
/** 文字卡、参考图卡 → 生图卡；生图卡 → 参考图卡或放大、抠图卡。不允许绕成环，只有自己的输出结果能接回来 */
export function linkProblem(doc: Pick<CanvasDoc, 'nodes' | 'edges'>, from: string, to: string): string | null {
  const a = doc.nodes.find((n) => n.id === from)
  const b = doc.nodes.find((n) => n.id === to)
  if (!a || !b) return '没有找到要连接的卡片'
  if (a.id === b.id) return '不能连到自己'
  if (a.type === 'gen' ? b.type !== 'ref' && !isTool(b) : b.type !== 'gen') return a.type === 'gen' ? '生图卡只能连到参考图卡，或者放大、抠图卡' : '这张卡只能连到生图卡'
  if (a.type === 'ref' && doc.edges.some((e) => e.from === to && e.to === from)) return null
  const reach = (id: string, seen = new Set<string>()): boolean =>
    id === from || doc.edges.some((e: Edge) => e.from === id && !seen.has(e.to) && (seen.add(e.to), reach(e.to, seen)))
  return reach(to) ? '这样会绕成一个圈，换一张卡试试' : null
}
