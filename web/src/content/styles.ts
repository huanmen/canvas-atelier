import type { ArtSpec, Ratio, SceneId, StyleId } from '../types'

export interface StylePreset {
  id: StyleId
  name: string
  engine: 'Krea' | 'Anything' | '通用' | 'Qwen' | 'Klein' | 'Z-Image' | 'Anima'
  group: string
  hint: string
  keywords: string
  ratio: Ratio
  cover: ArtSpec
  /** 润色时按画风补充的画面要素：[画面里已有这些字就跳过, 补充内容] */
  polish: [RegExp, string][]
  english: string
  /** 这套模板真正会拿去画的默认描述，放进画布后仍可改 */
  prompt: string
  /** 用的是哪套已安装工作流 */
  workflow: string
}

const cover = (scene: SceneId, seed: number, mood: ArtSpec['mood'] = []): ArtSpec => ({ scene, seed, ratio: '4:3', mood })

/** 不带画风的模型：描述原样送去，润色时只补这几样 */
const plainPolish: StylePreset['polish'] = [[/主体/, '主体明确，背景简洁'], [/光/, '柔和的自然光'], [/细节|质感/, '近处细节清楚'], [/构图/, '构图稳定，留有余地']]

export const STYLES: StylePreset[] = [
  {
    id: 'portrait', name: '自然人像', engine: 'Krea', group: '写实与设计', ratio: '3:4',
    hint: '柔光、真实肤感', keywords: '人物 写真 肖像 女孩 男孩 胶片 照片', cover: cover('portrait', 5),
    polish: [[/近景|半身|全身|特写/, '半身近景，人物略偏画面一侧'], [/逆光|侧光|自然光/, '柔和侧逆光勾出发丝轮廓'], [/景深|虚化/, '浅景深，背景轻轻虚化'], [/肤|皮肤/, '肤质自然细腻，保留真实纹理'], [/胶片|颗粒/, '低饱和胶片色调，带细微颗粒'], [/神态|眼神|表情/, '神态松弛，眼神安静']],
    english: 'natural portrait, soft side light, shallow depth of field, film grain',
    workflow: '官方 Krea 2 Turbo 文生图',
    prompt: 'Natural portrait of an adult woman in a linen shirt, soft window light, 85mm lens, realistic skin texture, clean background, editorial photography',
  },
  {
    id: 'product', name: '电商产品', engine: 'Krea', group: '写实与设计', ratio: '1:1',
    hint: '干净布光、主图构图', keywords: '商品 主图 白底 静物 包装 淘宝', cover: cover('product', 9),
    polish: [[/居中|构图/, '产品居中，四周留出文案空间'], [/光/, '大面积柔光从左上方打来，投影干净'], [/背景/, '同色系简洁背景，配一座圆形展台'], [/材质|质感/, '材质高光清晰，边缘利落'], [/色调|配色/, '整体不超过三种颜色']],
    english: 'studio product photography, clean softbox lighting, minimal set design',
    workflow: '官方 Krea 2 Turbo 文生图',
    prompt: 'Premium studio product photo of a frosted blue perfume bottle on a pale stone pedestal, softbox lighting, elegant minimalist commercial composition, clean neutral background, precise glass reflections, no watermark',
  },
  {
    id: 'poster', name: '中文海报', engine: 'Krea', group: '写实与设计', ratio: '3:4',
    hint: '大字版式、平面构成', keywords: '排版 字体 平面 宣传 活动 标题', cover: cover('poster', 14),
    polish: [[/标题|大字/, '主标题用一个超大单字压住画面'], [/留白/, '四边留足呼吸感'], [/竖排/, '副标题竖排在右上角'], [/配色|色/, '两种主色加一处点睛色'], [/纹理|颗粒/, '带轻微印刷颗粒']],
    english: 'Chinese typographic poster, bold single character, flat composition, print texture',
    workflow: '官方 Krea 2 Turbo 文生图',
    prompt: 'A contemporary Chinese tea poster, a ceramic cup and bamboo leaves, elegant cream and forest green palette, clean editorial layout, large clear Chinese headline "春日好茶", smaller text "一口春天", premium product photography',
  },
  {
    id: 'cinema', name: '电影风景', engine: 'Krea', group: '写实与设计', ratio: '16:9',
    hint: '宽幅、空气感', keywords: '风光 山 湖 日落 宽屏 大片', cover: cover('cinema', 12),
    polish: [[/远景|全景|航拍/, '宽幅远景，人物只占很小一点'], [/雾|云/, '山谷间有薄雾，层次由近到远变淡'], [/光|日出|日落/, '低角度的太阳贴近地平线'], [/前景/, '前景压一片深色剪影'], [/色调/, '冷暖对比的电影调色']],
    english: 'cinematic wide landscape, layered mist, low sun, teal and amber grading',
    workflow: '官方 Krea 2 Turbo 文生图',
    prompt: 'Cinematic landscape of a misty mountain lake at sunrise, a small wooden boat, layers of mountains, atmospheric perspective, warm rim light, teal and golden color palette, high detail',
  },
  {
    id: 'character', name: '角色设定', engine: 'Krea', group: '写实与设计', ratio: '4:3',
    hint: '三视图、配色卡', keywords: '人设 三视图 立绘 游戏 服装 设定集', cover: cover('character', 3),
    polish: [[/三视图|正面/, '正面、侧面、背面三视图并排'], [/背景/, '浅色纸面背景，没有多余场景'], [/配色|色/, '附一排配色色卡'], [/服装|衣/, '服装层次和配件交代清楚'], [/比例/, '全身比例一致，站姿自然']],
    english: 'character design sheet, front side and back views, color swatches, plain paper background',
    workflow: '官方 Krea 2 Turbo 文生图',
    prompt: 'Full body concept art of an adult female explorer wearing a practical teal jacket, leather boots and a small backpack, clear silhouette, neutral studio background, detailed costume design, professional game character illustration',
  },
  {
    id: 'ink', name: '水墨暗笔', engine: 'Krea', group: '写实与设计', ratio: '3:4',
    hint: '浓墨、夜色留白', keywords: '国画 山水 中国风 毛笔 古风 黑白', cover: cover('ink', 1),
    polish: [[/浓|淡/, '浓墨压近景，淡墨推远山'], [/留白/, '中段留白成雾'], [/月|光/, '一轮淡月是唯一亮处'], [/笔触|飞白/, '笔触边缘带飞白'], [/印/, '角落钤一方朱印']],
    english: 'dark ink wash painting, dry brush edges, misty negative space, pale moon',
    workflow: 'Krea 2 Turbo + darkbrush 水墨',
    prompt: 'monochrome ink wash style, ancient mountain temple among pines and mist, expressive brush texture, dramatic black and white contrast, generous negative space',
  },
  {
    id: 'anima', name: '二次元插画', engine: 'Anima', group: '动漫', ratio: '3:4',
    hint: '厚涂、赛璐璐、水彩、水墨都会，用英文写更准', keywords: '二次元 动漫 动画 漫画 插画 日系 厚涂 赛璐璐', cover: cover('anime-avatar', 5),
    polish: [[/adult|woman|man|成年/, 'adult character'], [/light|光/, 'soft rim light'], [/background|背景/, 'detailed background'], [/color|palette|色/, 'harmonious color palette']],
    english: 'anime illustration, clean line art, soft light, detailed background',
    workflow: '官方 Anima Turbo 1.2',
    prompt: 'cel shaded anime illustration, an adult woman with short dark hair in a yellow raincoat standing on a rainy rooftop at dusk, holding a clear umbrella, city lights reflected in the puddles, soft rim light, detailed background',
  },
  {
    id: 'anime-avatar', name: '动漫头像', engine: 'Anything', group: '动漫', ratio: '1:1',
    hint: '清亮大眼、平涂', keywords: '二次元 头像 少女 卡通 日系 漫画', cover: cover('anime-avatar', 1),
    polish: [[/特写|头像/, '头肩特写，正对镜头'], [/眼/, '眼睛通透有双层高光'], [/线/, '线条干净，平涂上色'], [/背景/, '纯色背景配一个浅色圆'], [/笑|表情/, '带一点浅笑']],
    english: 'anime avatar, cel shading, bright eyes with highlights, flat pastel background',
    workflow: '本地 Anything V5 工作流',
    prompt: 'masterpiece, best quality, portrait of an adult anime woman, blue jacket, warm smile, spring garden, soft light, detailed eyes, clean illustration',
  },
  {
    id: 'anime-scene', name: '动漫风景', engine: 'Anything', group: '动漫', ratio: '16:9',
    hint: '积云、海风、夏天', keywords: '二次元 天空 夏天 海边 场景 日系', cover: cover('anime-scene', 4),
    polish: [[/云/, '天边堆着大朵积云'], [/天空/, '天空占画面三分之二'], [/光/, '午后阳光明亮通透'], [/草|花/, '前景草地被风吹向一侧'], [/人/, '远处有一个小小的人影']],
    english: 'anime landscape, towering cumulus clouds, bright summer light, windy grass',
    workflow: '本地 Anything V5 工作流',
    prompt: 'masterpiece, best quality, anime landscape, wooden cottage beside a lake, green mountains, blue sky, fluffy white clouds, peaceful scenery, detailed illustration',
  },
  {
    id: 'moss', name: 'MOSS 通用预设', engine: '通用', group: '经典通用', ratio: '1:1',
    hint: '画风广，第一次用要多等几分钟', keywords: '通用 万能 自然 植物', cover: cover('moss', 1),
    polish: [[/主体/, '主体明确，背景简洁'], [/光/, '清晨的漫射光'], [/色/, '自然柔和的配色'], [/细节|质感/, '近处细节清楚'], [/构图/, '构图稳定，留有余地']],
    english: 'balanced composition, soft morning light, natural palette, fine detail',
    workflow: '官方 MOSS 文生图',
    prompt: '一张构图稳定的日常照片，主体清楚，清晨柔和光线，颜色自然，近处细节清晰',
  },
  {
    id: 'qwen', name: 'Qwen 通用预设', engine: 'Qwen', group: '经典通用', ratio: '1:1',
    hint: '先试这个，改图准，会写中文', keywords: '通用 默认 千问 改图 编辑 中文 文字 海报 菜单', cover: cover('poster', 6),
    polish: plainPolish,
    english: 'balanced composition, natural light, fine detail',
    workflow: '官方 Qwen Image 2.1 快速版',
    prompt: '一家小咖啡馆的木质招牌特写，上面写着“今日营业”，午后阳光，旁边一盆绿植，真实照片',
  },
  {
    id: 'klein', name: 'Klein 通用预设', engine: 'Klein', group: '经典通用', ratio: '1:1',
    hint: '改图快', keywords: '通用 FLUX 改图 编辑 快', cover: cover('product', 4),
    polish: plainPolish,
    english: 'balanced composition, natural light, fine detail',
    workflow: '官方 FLUX.2 Klein 4B',
    prompt: '木桌上的一只白色陶瓷花瓶，插着几枝黄色郁金香，窗边自然光，浅景深，真实照片',
  },
  {
    id: 'zimage', name: 'Z-Image 预设', engine: 'Z-Image', group: '经典通用', ratio: '3:4',
    hint: '出图快，能照姿势和线稿画', keywords: '通用 快速 写实 姿势 线稿 轮廓 控制', cover: cover('cinema', 7),
    polish: plainPolish,
    english: 'photorealistic, natural light, fine detail',
    workflow: '官方 Z-Image Turbo',
    prompt: '清晨的海边小镇，石板路，远处一座白色灯塔，薄雾，柔和的金色阳光，真实照片',
  },
]

export const STYLE_MAP = Object.fromEntries(STYLES.map((s) => [s.id, s])) as Record<StyleId, StylePreset>
