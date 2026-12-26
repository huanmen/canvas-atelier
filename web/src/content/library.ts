/**
 * 左侧模板库。前三个是开源 ComfyUI 官方模板；其余从社区整理而来，清单和每条的中英描述在 public/templates/ 里，
 * 由 tools/templates/build.py 生成，用到时才读。
 */
import type { FlowTag, GenNode, MyTemplate, Ratio, Scene, StyleId } from '../types'
import { EDIT_STYLE } from './sharedModels'
import { STYLE_MAP } from './styles'
import { TOOLS, type Tool } from './tools'
import { REF_SLOT, type Flow } from './workflows'

export interface LibraryTemplate {
  /** ComfyUI 官方模板编号，提交任务时作为 templateId 交给服务器 */
  id: string
  name: string
  purpose: string
  /** 效果图，在 public/template-previews/ 里 */
  preview: string
  prompt: string
  /** 描述的中文译文 */
  zh: string
  /** 必须带参考图才能画 */
  needsRef?: boolean
  /** 契约里 styleId 是必填项。选用同一引擎的画风，服务器还不认识 templateId 时也不会换成别的模型 */
  styleId: StyleId
}

const preview = (file: string) => `${import.meta.env.BASE_URL}template-previews/${file}`

/** 新增模板时必须有效果图，没有效果图的不放进来 */
export const LIBRARY: LibraryTemplate[] = [
  {
    id: 'image_krea2_turbo_t2i',
    name: 'Krea-2: 文生图',
    purpose: '写一段描述就能出图。擅长插画、概念图和有艺术感的画面。',
    preview: preview('image_krea2_turbo_t2i-1.webp'),
    prompt: 'A high-resolution, surreal digital illustration showing a human hand holding a martini glass. The image is overlaid with whimsical, expressive ink-style doodles, including a cartoon figure inside the glass, a drawn citrus wedge on the rim, and various abstract sketches and faces surrounding the glass against a clean, white background. The style seamlessly blends a realistic, lit photograph with loose, hand-drawn marker artistry, creating a playful and artistic juxtaposition.',
    zh: '一幅高分辨率的超现实数字插画：一只手举着马提尼酒杯，画面上叠着俏皮随性的墨水涂鸦，杯子里有个卡通小人，杯沿画着一片柑橘，四周散落着各种抽象草图和人脸，背景是干净的白色。打好光的真实照片与松散的马克笔手绘自然融在一起，形成有趣的艺术对比。',
    styleId: 'portrait',
  },
  {
    id: 'image_krea2_turbo_t2i_int8',
    name: 'Krea-2 Int8: 文生图',
    purpose: '同一个模型的 Int8 版，通常出图更快。适合反复试构图、一次画很多张。',
    preview: preview('image_krea2_turbo_t2i_int8-1.webp'),
    prompt: 'Ultra low angle action shot, male soccer player jumping mid-air high kick, clear vivid blue sky background, forced perspective blurry foreground cleat (white & electric yellow), sharp focused upper body, maroon jersey + white shorts, fully outstretched leg striking a standard soccer ball, harsh direct sunlight, heavy dark shadows, stadium poles & treetops at frame bottom, high contrast sports photography, visible coarse film grain, dynamic movement',
    zh: '超低角度动作抓拍：男足球运动员腾空高踢，背景是清澈鲜艳的蓝天。强透视，前景球鞋虚化（白色配荧光黄），上半身清晰对焦，酒红色球衣配白色短裤，腿完全伸直踢中一只标准足球。阳光强烈，阴影浓重，画面底部是球场灯杆和树梢。高对比体育摄影，胶片粗颗粒明显，动感十足。',
    styleId: 'portrait',
  },
  {
    id: 'image_krea2_turbo_int8_image_style_reference',
    name: 'Krea-2 Int8: 图像风格参考',
    purpose: '放一到两张参考图，照着它的画风画新内容。适合让一组图保持同一种风格。',
    preview: preview('image_krea2_turbo_int8_image_style_reference-1.webp'),
    prompt: `参考 ${REF_SLOT} 的画风，a white yeti with horns reading a book that is titled "Ostris + Krea2 Style Reference"`,
    zh: `参考 ${REF_SLOT} 的画风，一只长角的白色雪怪在读一本书，书名是「Ostris + Krea2 Style Reference」`,
    needsRef: true,
    styleId: 'portrait',
  },
]

/** 描述原样送去的 Krea 官方模板。模板换到 Krea 时用它，不会加上画风的前缀 */
export const PLAIN_KREA = 'image_krea2_turbo_t2i_int8'

const LIBRARY_MAP = new Map(LIBRARY.map((t) => [t.id, t]))
export const templateOf = (id?: string) => (id ? LIBRARY_MAP.get(id) : undefined)

// ---- 社区模板 ----
export interface GalleryItem {
  id: string
  name: string
  cat: string
  /** 原作者或来源 */
  by: string
  /** 默认用共享显卡上的哪个模型，放好后可以换 */
  model: 'krea' | 'moss' | 'qwen' | 'zimage' | 'anima'
  ratio: Ratio
  /** 描述的开头一段，搜索和提示用 */
  about: string
  /** 要先放一张图 */
  ref?: 1
  /** 重新排版的模板：改图时按 ratio 出图，不跟着参考图的比例 */
  fit?: 1
}
/** 描述的两种文字。orig 是原文用的哪一种 */
export interface Texts {
  orig: 'zh' | 'en'
  zh: string
  en: string
}

const file = (path: string) => `${import.meta.env.BASE_URL}templates/${path}`
/** 我的模板的编号以 my_ 开头，效果图在服务器上 */
export const isMine = (id: string) => id.startsWith('my_')
export const galleryPreview = (id: string) => (isMine(id) ? `/_studio/my-templates/${id}/preview` : file(`img/${id}.webp`))

const cache = new Map<string, Promise<unknown>>()
function read<T>(path: string): Promise<T> {
  let p = cache.get(path)
  if (!p) {
    p = fetch(file(path)).then((r) => (r.ok ? r.json() : Promise.reject())).catch(() => Promise.reject(new Error('网络不稳，请稍后再试')))
    // 没读到的下次重新读
    p.catch(() => cache.delete(path))
    cache.set(path, p)
  }
  return p as Promise<T>
}
export const loadGallery = () => read<{ cats: string[]; items: GalleryItem[] }>('index.json')

/** 模板的中英描述，参考图的位置用 REF_SLOT 占着 */
export async function loadTexts(id: string): Promise<Texts> {
  const own = LIBRARY_MAP.get(id)
  return own ? { orig: 'en', zh: own.zh, en: own.prompt } : read<Texts>(`t/${id}.json`)
}

/** 生图卡、任务、作品在界面上怎么称呼：工作流和模板用它们的名字，否则叫画风名 */
export const lookOf = ({ styleId, templateId, gallery, tool, flow }: { styleId: StyleId; templateId?: string; gallery?: GenNode['gallery']; tool?: Tool; flow?: FlowTag }) => {
  if (tool) return { name: TOOLS[tool].name, preview: undefined }
  if (gallery?.name) return { name: gallery.name, preview: galleryPreview(gallery.id) }
  const t = templateOf(templateId)
  return { name: flow?.name ?? t?.name ?? STYLE_MAP[styleId].name, preview: flow?.kind === 'flow' ? undefined : t?.preview }
}

const SCENE_OF: [RegExp, Scene][] = [[/海报/, 'poster'], [/漫画/, 'comic'], [/设定/, 'turnaround'], [/场景|风景|空间/, 'scenery'], [/二次元/, 'anime'], [/产品|周边|玩具|美食/, 'product'], [/人像/, 'photo'], [/改图|画风/, 'restyle']]
const sceneOf = (cat: string) => SCENE_OF.find(([r]) => r.test(cat))?.[1] ?? 'draw'

const withRef = (tag: FlowTag, gen: Flow['cards'][number], ref?: boolean): Flow =>
  ref ? { name: tag.name, tag, cards: [{ type: 'ref', x: 0, y: 0 }, { ...gen, x: 392 }], links: [[0, 1]] } : { name: tag.name, tag, cards: [gen], links: [] }

/** 模板放到画布上的样子：一张生图卡；要参考图的再配一张连好的参考图卡 */
export const flowOf = (t: LibraryTemplate) =>
  withRef({ id: t.id, name: t.name, kind: 'template', scene: 'draw' }, { type: 'gen', x: 0, y: 0, styleId: t.styleId, templateId: t.id, gallery: { id: t.id }, ratio: '1:1', prompt: t.prompt }, t.needsRef)

export const galleryFlow = (t: GalleryItem, texts: Texts) =>
  withRef({ id: t.id, name: t.name, kind: 'template', scene: sceneOf(t.cat), ...(t.fit && { lockRatio: true }) }, {
    type: 'gen', x: 0, y: 0, gallery: { id: t.id, name: t.name }, ratio: t.ratio,
    // Krea 走官方模板，描述原样送去，不会加上画风的前缀
    ...(t.model === 'krea' ? { styleId: 'portrait', templateId: PLAIN_KREA } : { styleId: t.ref ? EDIT_STYLE : t.model }),
    ...(t.ref && { mode: 'i2i' }), ...(t.fit && { outRatio: t.ratio }),
    prompt: texts[texts.orig],
  }, !!t.ref)

export const mineFlow = ({ id, name, card: { needsRef, ...card } }: MyTemplate) => withRef({ id, name, kind: 'template', scene: needsRef ? 'restyle' : 'draw' }, { type: 'gen', x: 0, y: 0, gallery: { id, name }, ...card }, needsRef)
