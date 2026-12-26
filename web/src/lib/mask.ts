/** 蒙版按原图像素导出。白色是要改的地方，黑色保持原图。 */

export function blankMask(width: number, height: number) {
  return new Uint8ClampedArray(width * height)
}

/** 导出的不透明蒙版按 RGB 亮度阈值读取，保持原尺寸；alpha 不作为选区。 */
export async function readMask(src: string) {
  const image = new Image()
  image.src = src
  try {
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const data = blankMask(canvas.width, canvas.height)
    for (let i = 0; i < data.length; i++) data[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) >= 128000 ? 255 : 0
    return { data, width: canvas.width, height: canvas.height }
  } catch {
    throw new Error('蒙版没有载入，请关闭后重试')
  }
}

export const featherValue = (value: number) => Math.max(0, Math.min(24, Math.round(value || 0)))

export function paintMask(mask: Uint8ClampedArray, width: number, height: number, x: number, y: number, radius: number, value: number) {
  const r = Math.max(1, Math.round(radius))
  const x0 = Math.max(0, Math.floor(x - r))
  const y0 = Math.max(0, Math.floor(y - r))
  const x1 = Math.min(width - 1, Math.ceil(x + r))
  const y1 = Math.min(height - 1, Math.ceil(y + r))
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      if ((px - x) ** 2 + (py - y) ** 2 <= r * r) mask[py * width + px] = value
    }
  }
}

/** 屏幕坐标换成原图像素。缩放和平移都按显示区域计算。 */
export function pointOnImage(clientX: number, clientY: number, box: { left: number; top: number; width: number; height: number }, width: number, height: number) {
  return {
    x: ((clientX - box.left) / box.width) * width,
    y: ((clientY - box.top) / box.height) * height,
  }
}

/** 选区外的像素必须和原图完全一样。 */
export function compositeOutside(original: Uint8ClampedArray, edited: Uint8ClampedArray, mask: Uint8ClampedArray) {
  const out = new Uint8ClampedArray(original.length)
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const src = mask[i] > 0 ? edited : original
    out[p] = src[p]
    out[p + 1] = src[p + 1]
    out[p + 2] = src[p + 2]
    out[p + 3] = src[p + 3]
  }
  return out
}
