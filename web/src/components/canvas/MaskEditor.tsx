import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { blankMask, paintMask, readMask, featherValue } from '../../lib/mask'
import { toast } from '../../store/ui'

/** 在原图上涂出要改的地方。蒙版尺寸始终等于原图像素。 */
export function MaskEditor({ src, initialMask, feather, onSave, onClose }: { src: string; initialMask?: string; feather: number; onSave: (mask: string | undefined, feather: number) => void; onClose: () => void }) {
  const view = useRef<HTMLCanvasElement>(null)
  const image = useRef<HTMLImageElement | null>(null)
  const mask = useRef<Uint8ClampedArray | null>(null)
  const history = useRef<Uint8ClampedArray[]>([])
  const future = useRef<Uint8ClampedArray[]>([])
  const drawing = useRef(false)
  const panning = useRef(false)
  const last = useRef<{ x: number; y: number } | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const [tool, setTool] = useState<'brush' | 'eraser' | 'pan'>('brush')
  const [size, setSize] = useState(24)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [soft, setSoft] = useState(featherValue(feather))
  const [loaded, setLoaded] = useState('')
  const [error, setError] = useState('')
  const [ratio, setRatio] = useState(0)
  const ready = loaded === JSON.stringify([src, initialMask])

  const draw = () => {
    const canvas = view.current
    const img = image.current
    const data = mask.current
    if (!canvas || !img || !data) return
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.setTransform(zoom, 0, 0, zoom, pan.x, pan.y)
    ctx.drawImage(img, 0, 0)
    const overlay = document.createElement('canvas')
    overlay.width = img.naturalWidth
    overlay.height = img.naturalHeight
    const paint = overlay.getContext('2d')!
    const pixels = paint.createImageData(img.naturalWidth, img.naturalHeight)
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue
      pixels.data[i * 4] = 220
      pixels.data[i * 4 + 1] = 64
      pixels.data[i * 4 + 2] = 64
      pixels.data[i * 4 + 3] = 110
    }
    paint.putImageData(pixels, 0, 0)
    ctx.drawImage(overlay, 0, 0)
  }

  useEffect(() => {
    let cancelled = false
    setLoaded('')
    setError('')
    setSoft(featherValue(feather))
    image.current = null
    mask.current = null
    history.current = []
    future.current = []
    drawing.current = false
    panning.current = false
    pointers.current.clear()
    setZoom(1)
    setPan({ x: 0, y: 0 })
    const img = new Image()
    img.onload = async () => {
      let data = blankMask(img.naturalWidth, img.naturalHeight)
      try {
        if (initialMask) {
          const restored = await readMask(initialMask)
          if (restored.width === img.naturalWidth && restored.height === img.naturalHeight) data = restored.data
        }
      } catch {
        if (!cancelled) setError('蒙版没有载入，请关闭后重试')
        return
      }
      if (cancelled) return
      image.current = img
      mask.current = data
      const canvas = view.current
      if (canvas) {
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        setRatio(img.naturalWidth / img.naturalHeight)
      }
      draw()
      setLoaded(JSON.stringify([src, initialMask]))
    }
    img.onerror = () => { if (!cancelled) setError('图片没有载入，请关闭后重试') }
    img.src = src
    return () => { cancelled = true; img.onload = null; img.onerror = null }
  }, [src, initialMask])

  useEffect(() => { draw() }, [zoom, pan])

  const remember = () => {
    if (!mask.current) return
    history.current.push(mask.current.slice())
    future.current = []
  }

  const stroke = (clientX: number, clientY: number) => {
    const canvas = view.current
    const img = image.current
    const data = mask.current
    if (!canvas || !img || !data) return
    const box = canvas.getBoundingClientRect()
    const cssX = ((clientX - box.left) / box.width) * canvas.width
    const cssY = ((clientY - box.top) / box.height) * canvas.height
    const to = { x: (cssX - pan.x) / zoom, y: (cssY - pan.y) / zoom }
    const from = last.current ?? to
    const radius = size / zoom
    // 划得快时浏览器只报几个点，沿途补上，笔迹才不会断开
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / Math.max(1, radius / 2)))
    for (let i = 1; i <= steps; i++) paintMask(data, img.naturalWidth, img.naturalHeight, from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, radius, tool === 'eraser' ? 0 : 255)
    last.current = to
    draw()
  }

  const exportMask = () => {
    if (!ready) return
    const img = image.current
    const data = mask.current
    if (!img || !data) return
    if (!data.some((v) => v > 0)) {
      if (!initialMask) return toast('请先涂抹要改的地方')
      onSave(undefined, 0)
      toast('已移除涂抹，接下来会编辑整张图')
      onClose()
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')!
    const pixels = ctx.createImageData(canvas.width, canvas.height)
    for (let i = 0; i < data.length; i++) {
      pixels.data[i * 4] = data[i]
      pixels.data[i * 4 + 1] = data[i]
      pixels.data[i * 4 + 2] = data[i]
      pixels.data[i * 4 + 3] = 255
    }
    ctx.putImageData(pixels, 0, 0)
    onSave(canvas.toDataURL('image/png'), soft)
    onClose()
  }

  // 窗口挂在卡片下面，React 会把按下事件传给卡片；不拦住，涂抹时卡片会跟着被拖走
  return createPortal(
    <div onPointerDown={(e) => e.stopPropagation()} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-label="涂抹要改的地方">
      <div className="w-[min(720px,100%)] rounded-xl bg-raised p-3 shadow-card">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
          <button onClick={() => setTool('brush')} className="rounded border border-line px-2 py-1">画笔</button>
          <button onClick={() => setTool('eraser')} className="rounded border border-line px-2 py-1">橡皮擦</button>
          <button onClick={() => setTool('pan')} className="rounded border border-line px-2 py-1">平移</button>
          <label className="flex items-center gap-1">笔刷 <input aria-label="笔刷大小" type="range" min={4} max={80} value={size} onChange={(e) => setSize(+e.target.value)} /></label>
          <label className="flex items-center gap-1">羽化 <input aria-label="边缘羽化" type="range" min={0} max={24} value={soft} onChange={(e) => setSoft(featherValue(+e.target.value))} /></label>
          <button onClick={() => { const prev = history.current.pop(); if (!prev || !mask.current) return; future.current.push(mask.current.slice()); mask.current = prev; draw() }} className="rounded border border-line px-2 py-1">撤销</button>
          <button onClick={() => { const next = future.current.pop(); if (!next || !mask.current) return; history.current.push(mask.current.slice()); mask.current = next; draw() }} className="rounded border border-line px-2 py-1">重做</button>
          <button onClick={() => { if (!mask.current || !image.current) return; remember(); mask.current = blankMask(image.current.naturalWidth, image.current.naturalHeight); draw() }} className="rounded border border-line px-2 py-1">清空</button>
          <button onClick={() => setZoom((z) => Math.min(3, z + 0.25))} className="rounded border border-line px-2 py-1">放大</button>
          <button onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} className="rounded border border-line px-2 py-1">缩小</button>
          <button disabled={!ready} onClick={exportMask} className="ml-auto rounded border border-line px-2 py-1 disabled:opacity-40">完成</button>
          <button onClick={onClose} className="rounded border border-line px-2 py-1">取消</button>
        </div>
        <canvas
          ref={view}
          style={ratio ? { width: `min(100%, calc(70vh * ${ratio}))` } : undefined}
          className="mx-auto block h-auto w-full touch-none rounded-lg bg-sunken"
          onPointerDown={(e) => {
            if (!ready) return
            pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
            e.currentTarget.setPointerCapture(e.pointerId)
            if (tool === 'pan' || e.shiftKey || pointers.current.size > 1) {
              panning.current = true
              return
            }
            drawing.current = true
            last.current = null
            remember()
            stroke(e.clientX, e.clientY)
          }}
          onPointerMove={(e) => {
            const prev = pointers.current.get(e.pointerId)
            pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
            if (panning.current && prev) {
              setPan((p) => ({ x: p.x + e.clientX - prev.x, y: p.y + e.clientY - prev.y }))
              return
            }
            if (drawing.current) stroke(e.clientX, e.clientY)
          }}
          onPointerUp={(e) => {
            pointers.current.delete(e.pointerId)
            drawing.current = false
            panning.current = false
          }}
        />
        {error ? <p role="alert" className="mt-2 text-xs text-ink-3">{error}</p> : !ready && <p className="mt-2 text-xs text-ink-3">正在载入图片和蒙版…</p>}
        <p className="mt-2 text-xs text-ink-3">红色半透明是要改的地方。选平移，或用两根手指拖动。选区外会保留原图像素。</p>
      </div>
    </div>,
    document.body,
  )
}
