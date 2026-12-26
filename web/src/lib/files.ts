import { loadArt } from '../art'
import type { ImageSource } from '../types'
import { uploadAsset } from './api'

const MAX_EDGE = 1400

export const toDataUrl = (blob: Blob) =>
  new Promise<string>((ok, no) => {
    const reader = new FileReader()
    reader.onload = () => ok(reader.result as string)
    reader.onerror = () => no(new Error('图片没有读出来，请换一张试试'))
    reader.readAsDataURL(blob)
  })

/** 缩到合适大小；本来就不大的原样返回 */
async function shrink(dataUrl: string) {
  const img = new Image()
  img.src = dataUrl
  try {
    await img.decode()
  } catch {
    throw new Error('浏览器打不开这张图，请换成 JPG 或 PNG')
  }
  const width = img.naturalWidth || 800
  const height = img.naturalHeight || 800
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height))
  if (scale === 1 && dataUrl.length < 600_000) return { dataUrl, width, height }
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.88), width: canvas.width, height: canvas.height }
}

export async function fetchImage(url: string): Promise<Blob> {
  let res: Response
  try {
    res = await fetch(url, { credentials: 'same-origin' })
  } catch {
    throw new Error('图片没有取到，请检查网络后再试')
  }
  if (!res.ok) throw new Error(`图片没有取到（服务器返回 ${res.status}）`)
  const blob = await res.blob()
  if (!blob.type.startsWith('image/')) throw new Error('服务器返回的不是图片')
  return blob
}

/** 任何来源的图片都换成真实的图片数据，供上传或随对话发送 */
export async function imageData(source: ImageSource): Promise<string> {
  if (source.kind === 'upload') return source.dataUrl
  const url = source.kind === 'remote' ? source.url : await loadArt(source.art, false)
  return (await shrink(await toDataUrl(await fetchImage(url)))).dataUrl
}

/** 把图片存到服务器，返回可以写进画布的地址 */
export async function uploadImage(source: ImageSource, filename: string): Promise<Extract<ImageSource, { kind: 'remote' }>> {
  const dataUrl = await imageData(source)
  const ext = /^data:image\/(\w+)/.exec(dataUrl)?.[1]?.replace('jpeg', 'jpg') ?? 'png'
  const asset = await uploadAsset(`${filename.replace(/\.\w+$/, '') || '参考图'}.${ext}`, dataUrl)
  return { kind: 'remote', url: asset.url, assetId: asset.id, ...(source.kind !== 'art' ? { width: source.width, height: source.height } : {}) }
}

const ASSET = /^\/_studio\/assets\/([\w-]+)$/
/** 站内图片的编号；不是上传过的图就没有 */
export const assetIdOf = (url: string) => ASSET.exec(url)?.[1]
/** 蒙版原样存到服务器，返回地址 */
export const storeMask = async (dataUrl: string) => (await uploadAsset('蒙版.png', dataUrl)).url

/** 服务器一次最多收 20 MB，图片转成文字后会大三分之一 */
const MAX_BYTES = 14 * 1024 * 1024

/** 正在往上传图的参考图卡 */
export const uploadingCards = new Set<string>()

/** 读取本地图片、缩到合适大小并存到服务器。放大和抠图要原图：full 时只要服务器收得下就不压 */
export async function uploadFile(file: File, full = false) {
  if (!file.type.startsWith('image/')) throw new Error('这个文件不是图片，请选 JPG、PNG 或 WebP')
  if (full && file.size <= MAX_BYTES && /^image\/(png|jpeg|webp)$/.test(file.type)) {
    const dataUrl = await toDataUrl(file)
    const img = new Image()
    img.src = dataUrl
    await img.decode().catch(() => { throw new Error('浏览器打不开这张图，请换成 JPG 或 PNG') })
    return uploadImage({ kind: 'upload', dataUrl, width: img.naturalWidth, height: img.naturalHeight }, file.name)
  }
  return uploadImage({ kind: 'upload', ...(await shrink(await toDataUrl(file))) }, file.name)
}

/** 成图的预览（最长边 1600）和小图。原图有好几兆，只在下载和送去处理时用 */
const REMOTE_RESULT = /^\/_studio\/(comfy-asset\/[\w-]+|works\/[\w-]+\/file)$/
export const viewOf = (url: string) => (REMOTE_RESULT.test(url) ? `${url}?view=1` : url)
export const smallOf = (url: string) => (/^\/_studio\/comfy-asset\/[\w-]+$/.test(url) ? `${url}?thumb=1` : viewOf(url))

export type SaveAs = 'png' | 'jpg' | 'webp'
export const SAVE_AS: { value: SaveAs; label: string; hint: string }[] = [
  { value: 'png', label: 'PNG', hint: '原图，不压缩' },
  { value: 'jpg', label: 'JPG', hint: '小，适合发聊天' },
  { value: 'webp', label: 'WebP', hint: '最小，适合网页' },
]
const MIME: Record<SaveAs, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }

/** 下载原图。格式和原图一样时一个字节都不改 */
export async function downloadImage(url: string, name: string, format: SaveAs = 'png') {
  let blob = await fetchImage(url)
  if (blob.type !== MIME[format]) {
    const bitmap = await createImageBitmap(blob).catch(() => { throw new Error('图片没有转换成功，请换一种格式') })
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext('2d')!
    // JPG 没有透明，垫成白底
    if (format === 'jpg') {
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.drawImage(bitmap, 0, 0)
    blob = await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('图片没有转换成功，请换一种格式'))), MIME[format], 0.94))
  }
  saveBlob(blob, `${name}.${format}`)
}

export function saveBlob(blob: Blob, filename: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}

/** 对话记录里用的小图。浏览器打不开的图原样返回 */
export async function thumbnail(dataUrl: string): Promise<string> {
  try {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const scale = 224 / Math.max(img.naturalWidth, img.naturalHeight)
    if (!(scale < 1)) return dataUrl
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.85)
  } catch {
    return dataUrl
  }
}
