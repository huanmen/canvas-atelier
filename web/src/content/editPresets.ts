/** 图生图、改图卡上的常用句子。点一下写进描述，已经 @ 的参考图会留着 */
export interface EditPreset {
  id: string
  name: string
  /** 鼠标停上去时的说明 */
  hint: string
  prompt: string
}

export const EDIT_PRESETS: EditPreset[] = [
  { id: 'outfit', name: '服装替换', hint: '改衣服，保住脸、动作和手里的东西', prompt: '只把人物身上的衣服换成……。保持脸、发型、姿势、手里的物品和背景不变。' },
  { id: 'recolor', name: '局部改色', hint: '只改某一块的颜色', prompt: '只把……的颜色改成……。其他颜色、材质和构图保持不变。' },
  { id: 'swap', name: '局部替换', hint: '把一件东西换成另一件', prompt: '只把……换成……。其余人物、姿势、服装和背景都保持不变。' },
  { id: 'remove', name: '物体移除', hint: '删掉点名的一件东西', prompt: '去掉……。其余人物、姿势、服装和背景都保持不变。' },
  { id: 'background', name: '背景替换', hint: '换环境，人物不动', prompt: '只把背景换成……。保持人物的脸、服装、姿势和构图不变。' },
  { id: 'hair', name: '发型头饰', hint: '改发型、帽子或头上的装饰', prompt: '只把头上的……换成……。保持脸、服装、姿势和背景不变。' },
]

export const RESTYLE_PRESETS: EditPreset[] = [
  { id: 'anime', name: '动画截图', hint: '赛璐璐上色，手绘背景', prompt: '把整张图重画成日本动画电影的画面：干净的线条，赛璐璐上色，手绘背景。人物、动作和构图保持一致。' },
  { id: 'watercolor', name: '水彩', hint: '晕染和纸纹', prompt: '把整张图重画成水彩插画：透明的晕染，看得见纸纹，边缘有水痕，配色清淡。人物、动作和构图保持一致。' },
  { id: 'thick', name: '厚涂', hint: '笔触明显，光影强', prompt: '把整张图重画成日系厚涂插画：看得见笔触，强烈的光影对比，头发和布料有体积感。人物、动作和构图保持一致。' },
  { id: 'oil', name: '油画', hint: '画布纹理，古典光线', prompt: '把整张图重画成古典油画：厚重的颜料笔触，画布纹理，温暖的侧光。人物、动作和构图保持一致。' },
  { id: 'clay', name: '黏土', hint: '像定格动画里的小人偶', prompt: '把整张图重做成黏土定格动画：圆润的黏土质感，能看到指纹痕迹，柔和的棚拍光。人物、动作和构图保持一致。' },
  { id: 'detail', name: '增加细节', hint: '画风不变，画得更精细', prompt: '保持画风、人物、构图和每一处的颜色不变，把整张图画得更精细：补充头发、布料和背景的细节，加强光影层次，线条干净。' },
]
