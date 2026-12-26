/** 对话框上方的快捷指令。ask 是真正发给模型的话，label 是按钮和对话里显示的字 */
export type Intent = 'polish' | 'storyboard' | 'translate' | 'light'

export const QUICK_ACTIONS: { intent: Intent; label: string; ask: string }[] = [
  { intent: 'polish', label: '帮我润色提示词', ask: '帮我润色画面提示词：保留原话，补上镜头、光线和质感，给出可以直接用来出图的版本。' },
  { intent: 'storyboard', label: '扩写四格分镜', ask: '把画面描述扩写成四格分镜，从环境推到人物再到细节，每格写成一段可以单独出图的描述。' },
  { intent: 'translate', label: '翻译成专业英文提示词', ask: '把画面描述翻译成专业的英文生图提示词。' },
  { intent: 'light', label: '构图与光线建议', ask: '针对画面描述给出几种构图与光线的搭配建议，每种写成可以直接出图的描述。' },
]
