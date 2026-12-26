/** 自带工作流：来自已安装、能在共享显卡上运行的开源图。放进画布后描述和选项都能改。 */
import { EDIT_STYLE, MODE_NAME, sharedModelOf } from './sharedModels'
import { STYLE_MAP } from './styles'
import { TOOLS, type Tool } from './tools'
import type { CanvasNode, FlowTag, GenNode, Ratio, Scene, StyleId } from '../types'

/** 描述里给参考图留的位置，放到画布上时换成那张卡的真实名字 */
export const REF_SLOT = '@参考图'

interface WorkflowCard {
  type: CanvasNode['type']
  x: number
  y: number
  title?: string
  /** 参考图卡的名字；没写就叫「参考图 N」 */
  name?: string
  /** 前一张生图卡的成图会自动送到这张参考图卡 */
  output?: true
  styleId?: StyleId
  templateId?: string
  ratio?: Ratio
  prompt?: string
  mode?: GenNode['mode']
  outRatio?: Ratio
  /** 这张卡的版式固定，画幅不能改 */
  lockRatio?: true
  gallery?: GenNode['gallery']
  tool?: Tool
  source?: GenNode['source']
  params?: GenNode['params']
}

/** 左侧「工作流」页的分类，按这个顺序排 */
export const FLOW_KINDS = ['文生图', '图生图', '改图', '二次元', '放大', '抠图', '控制构图'] as const

export interface Workflow extends Pick<FlowTag, 'scene' | 'lockRatio' | 'base'> {
  id: string
  kind: (typeof FLOW_KINDS)[number]
  /** 按画风名也能搜到 */
  cover: StyleId
  name: string
  hint: string
  /** 实际使用的模型和工作流来源 */
  source: string
  cards: WorkflowCard[]
  links: [number, number][]
}
/** 能放到画布上的一整套：工作流、模板、我的模板都换成这个样子再放 */
export type Flow = Pick<Workflow, 'name' | 'cards' | 'links'> & { tag: FlowTag }
export const tagOf = ({ id, name, scene, lockRatio, base }: Workflow): FlowTag => ({ id, name, kind: 'flow', ...(scene && { scene }), ...(lockRatio && { lockRatio }), ...(base && { base }) })

const COL = 392
/** 两张卡之间留的空，要写得下工作流的名字 */
const GAP = 176

const styleFlow = (id: StyleId, name: string, hint: string, scene: Scene = 'draw', kind: Workflow['kind'] = '文生图', flowId: string = id): Workflow => ({
  id: flowId, kind, cover: id, name, hint, scene, base: true,
  source: STYLE_MAP[id].workflow,
  cards: [{ type: 'gen', x: 0, y: 0, styleId: id, prompt: STYLE_MAP[id].prompt }],
  links: [],
})

type RefGen = Pick<WorkflowCard, 'mode' | 'outRatio'> & { styleId?: StyleId; prompt: string }
/** 一张参考图卡连一张生图卡 */
const refFlow = (kind: Workflow['kind'], id: string, name: string, hint: string, scene: Scene, { styleId = EDIT_STYLE, prompt, ...gen }: RefGen, more: Pick<Workflow, 'lockRatio' | 'base'> = {}): Workflow => ({
  id, kind, cover: styleId, name, hint, scene, ...more,
  source: `${sharedModelOf(styleId).name} ${MODE_NAME[gen.mode!]}`,
  cards: [{ type: 'ref', x: 0, y: 0 }, { type: 'gen', x: COL, y: 0, styleId, prompt: `${REF_SLOT} ${prompt}`, ...gen }],
  links: [[0, 1]],
})

export const flowPreview = (id: string) => `${import.meta.env.BASE_URL}workflow-previews/${id}.webp`

/** 画风用同一批封面 */
export const stylePreview = (id: StyleId) => flowPreview(id === 'moss' ? 'moss-t2i' : id)

const TURNAROUND = '角色设定三视图：同一个角色的全身正面、全身侧面、全身背面，从左到右并排站立，大小一致，双手自然放下。发型、服装和配饰与图中一致，纯白背景，没有文字。'

export const WORKFLOWS: Workflow[] = [
  styleFlow('qwen', 'Qwen 文生图', '什么都能画，会写中文。招牌、菜单、海报上的字放在引号里。'),
  styleFlow('zimage', '快速文生图', 'Z-Image，十秒左右一张写实照片，适合反复试。', 'photo'),
  styleFlow('portrait', '自然人像', 'Krea，柔光和真实肤感。可改人物、衣服和光线。', 'photo'),
  styleFlow('poster', '中文海报', 'Krea，大字版式。引号里的字可以改。', 'poster'),
  styleFlow('cinema', '电影风景', 'Krea，宽幅大景。可改场景和色调。', 'scenery'),
  styleFlow('character', '角色设定', 'Krea，全身角色概念图。可改服装和配件。', 'anime'),
  styleFlow('moss', 'MOSS 文生图', '画风广。第一次用要多等几分钟。', 'draw', '文生图', 'moss-t2i'),

  refFlow('图生图', 'restyle', '换画风', '放一张图，整张换成另一种画风。画风那句可以改。', 'restyle', { mode: 'i2i', prompt: '把整张图重画成吉卜力式的手绘水彩动画画面：柔和的水彩晕染，细腻的手绘背景，温暖的自然光。人物、动作和构图保持一致。' }, { base: true }),
  refFlow('图生图', 'enrich', '增加细节', '放一张图，画面不变，补上材质、光影和背景细节。', 'restyle', { mode: 'i2i', prompt: '保持画风、人物、构图和每一处的颜色不变，把整张图画得更精细：补充头发、布料和饰品的纹理，丰富背景里的细节，加强光影层次，线条干净。' }),
  refFlow('图生图', 'scene', '同一角色换场景', '放一张角色图，写新的场景和动作。发型、衣服和画风照原图。', 'anime', { mode: 'i2i', outRatio: '4:3', prompt: '同一个角色坐在咖啡馆靠窗的桌边，双手捧着一本打开的书，低头看书，桌上有一杯拿铁，午后阳光。只保留角色的长相、发型、服装和画风，姿势、背景和手里的东西都按这段描述重新画。' }),
  refFlow('图生图', 'product', '电商产品', '放一张产品照片，换成影棚布光的电商主图。产品的外形和标志照原图。', 'product', { mode: 'i2i', outRatio: '1:1', prompt: '用图中的产品拍一张电商主图：产品完整居中，立在浅米色的圆形展台上，柔和的影棚布光，干净的浅灰渐变背景，脚下有自然的投影。产品的外形、颜色、材质和标志与图中完全一致，不要多余的文字。' }),
  refFlow('图生图', 'ink', '水墨', '放一张风景、动物或人物，重画成中国水墨画。', 'scenery', { mode: 'i2i', prompt: '把这张图重画成中国水墨画：宣纸底，浓墨画近景，淡墨推远山，笔触有飞白，中间大片留白成雾，黑白为主。主体和构图与图中一致，没有文字和印章。' }),
  refFlow('图生图', 'turnaround', '角色三视图', '放一张角色图，画出正面、侧面和背面。', 'turnaround', { mode: 'i2i', outRatio: '16:9', prompt: TURNAROUND }, { lockRatio: true }),

  refFlow('改图', 'image-to-image', '改图', '原图为底，只改你写的那一处。可以先涂抹要改的地方。', 'edit', { mode: 'edit', prompt: '把光线改成傍晚的暖色斜阳，人物、物品和构图保持不变' }, { base: true }),
  refFlow('改图', 'recolor', '局部改色', '只换一处的颜色，其他都不动。', 'edit', { mode: 'edit', prompt: '只把……的颜色改成……。其他颜色、材质和构图保持不变。' }),
  refFlow('改图', 'swap', '局部替换', '把画面里的一件东西换成另一件。', 'edit', { mode: 'edit', prompt: '只把……换成……。其余人物、姿势、服装和背景都保持不变。' }),
  refFlow('改图', 'remove', '移除物体', '写明要去掉什么。旁边有相似的东西时，先涂抹位置更准。', 'edit', { mode: 'edit', prompt: '去掉……，补全后面的背景。' }),

  styleFlow('anima', '二次元插画', 'Anima，约二十秒一张。厚涂、赛璐璐、水彩、水墨都会，用英文写更准。', 'anime', '二次元'),
  refFlow('二次元', 'anime-avatar', '动漫头像', '放一张人物照片或插画，画成动漫头像。发型、眼镜和衣服照原图。', 'anime', { mode: 'i2i', outRatio: '1:1', prompt: '把图中的人物重画成日本电视动画里的角色头像：头肩特写，眼睛大而明亮，虹膜有渐变和高光，鼻子和嘴画得小巧简洁，头发分成一束束并带亮边高光，干净的细线条，赛璐璐两层阴影，背景是柔和的浅色光斑。发型、发色、眼镜、配饰和衣服的颜色与图中一致，一眼能认出是同一个人。' }),
  refFlow('二次元', 'anime-scene', '动漫风景', '放一张风景或街景照片，画成动画电影的背景。', 'scenery', { mode: 'i2i', prompt: '把这张风景照重画成日本动画电影的背景画：通透的蓝天和大朵积云，手绘的草木和建筑，阳光明亮，色彩清新。景物的位置和构图与图中一致，没有文字。' }),
  {
    id: 'original-character', kind: '二次元', cover: 'anima', scene: 'anime', name: '原创角色到三视图',
    hint: '先画一个角色，满意后再点第二张卡，自动用它画三视图。',
    source: `Anima 出角色，${sharedModelOf(EDIT_STYLE).name} 画三视图`,
    cards: [
      { type: 'gen', x: 0, y: 0, styleId: 'anima', ratio: '3:4', prompt: 'full body character concept, an adult woman with short silver hair, long navy coat with gold trim, white shirt, black boots, standing straight, facing viewer, simple white background, clean line art, cel shading' },
      { type: 'ref', x: 348 + GAP, y: 0, name: '角色', output: true },
      { type: 'gen', x: 348 + GAP + 248 + GAP, y: 0, styleId: EDIT_STYLE, mode: 'i2i', outRatio: '16:9', lockRatio: true, prompt: `${REF_SLOT} ${TURNAROUND}` },
    ],
    links: [[0, 1], [1, 2]],
  },
  refFlow('二次元', 'anime-photo', '照片转动漫', '放一张照片，保留人物和构图，画成动画截图。', 'restyle', { mode: 'i2i', prompt: '把这张照片重画成日本动画电影的画面：干净的线条，赛璐璐上色，手绘背景。人物的发型、眼镜、衣服、姿势和构图保持一致，一眼能认出是同一个人。' }),
  refFlow('二次元', 'line-color', '线稿上色', '放一张黑白线稿，按原线条上色。想要的颜色写在描述里。', 'line', { mode: 'i2i', prompt: '给这张线稿上色，线条和构图完全不变。赛璐璐动漫上色，衣服用青绿和米白，头发深棕，背景是傍晚的暖橙色光线，有柔和的阴影和高光。' }),
  refFlow('二次元', 'line-extract', '提取线稿', '放一张插画或照片，变成干净的黑白线稿，可以再拿去上色。', 'line', { mode: 'i2i', prompt: '把这张图转成干净的黑白线稿：纯白背景，清晰有力的黑色墨线，没有灰色和阴影，保留人物、衣服和主要背景的轮廓，构图不变。' }),
  refFlow('二次元', 'expressions', '角色表情表', '放一张角色图，画出九种表情。发型、服装和画风照原图。', 'faces', { mode: 'i2i', outRatio: '1:1', prompt: '角色表情表：同一个角色的头肩像，三乘三共九格，纯白背景，发型、服装和画风与图中一致，大小统一，手里不拿东西。九种表情依次是：开心、生气、难过、惊讶、害羞、得意、无语、大哭、困倦。没有文字。' }, { lockRatio: true }),
  refFlow('二次元', 'comic', '角色四格漫画', '放一张角色图，画成四格漫画。每格的动作和引号里的台词可以改。', 'comic', { mode: 'i2i', outRatio: '3:4', prompt: '用图中的角色画一页四格漫画，两列两行，黑色边框，画风和服装与图中一致。第一格：角色闻到香味，睁大眼睛，气泡「好香」。第二格：角色跑向冒着热气的面摊。第三格：角色捧着面碗大口吃面。第四格：角色摸着肚子满足地笑，气泡「再来一碗」。除气泡里的字外没有其他文字。' }, { lockRatio: true }),

  {
    id: 'upscale', kind: '放大', cover: 'cinema', scene: 'upscale', name: '高清放大', hint: '放一张图，放大 2 倍或 4 倍，补清细节。',
    source: `${TOOLS.upscale.model} 超分`,
    cards: [{ type: 'ref', x: 0, y: 0 }, { type: 'gen', x: COL, y: 0, tool: 'upscale' }],
    links: [[0, 1]],
  },
  {
    id: 'draw-upscale', kind: '放大', cover: 'anima', scene: 'draw', name: '出图后放大', hint: '先画一张，满意了再放大。画好的图会自动送到放大卡。',
    source: `Anima 出图，${TOOLS.upscale.model} 超分`,
    cards: [{ type: 'gen', x: 0, y: 0, styleId: 'anima', prompt: STYLE_MAP.anima.prompt }, { type: 'gen', x: 348 + GAP, y: 0, tool: 'upscale' }],
    links: [[0, 1]],
  },
  {
    id: 'cutout', kind: '抠图', cover: 'product', scene: 'cutout', name: '抠图透明底', hint: '放一张图，去掉背景，留下透明底的主体。',
    source: `${TOOLS.cutout.model} 去背景`,
    cards: [{ type: 'ref', x: 0, y: 0 }, { type: 'gen', x: COL, y: 0, tool: 'cutout' }],
    links: [[0, 1]],
  },
  refFlow('控制构图', 'pose', '按姿势出图', '放一张人物照，只借用姿势，人和场景按描述重新画。', 'pose', { mode: 'pose', prompt: '一名宇航员站在火星红色沙漠上，白色宇航服，远处有环形山，电影感照片' }),
  refFlow('控制构图', 'line', '按线稿出图', '放一张线稿或照片，照着线条和轮廓上色、换材质。', 'line', { styleId: 'zimage', mode: 'line', prompt: '童话绘本水彩插画，雪山脚下的木屋，红色屋顶，旁边一棵大树，门前小路，傍晚暖色天空' }),
]
export const FLOW_MAP = new Map(WORKFLOWS.map((w) => [w.id, w]))
