/** 只处理一张图、不用写描述的工作流。服务器按 mode 选工作流，任务里用 modelLabel 认回来 */
export type Tool = 'upscale' | 'cutout'

export const TOOLS: Record<Tool, { name: string; model: string; about: string; run: string }> = {
  upscale: { name: '高清放大', model: 'SeedVR2', about: '照原图补清细节，不改画面内容。最长边到 4096 像素为止。', run: '开始放大' },
  cutout: { name: '抠图透明底', model: 'BiRefNet v2', about: '留下主体，去掉背景，得到透明底的 PNG。', run: '开始抠图' },
}
export const FIRST_RUN = '这个模型不常驻显卡，开机后第一次用要多等一会儿下载。'

export const toolOf = (modelLabel: string) => (Object.keys(TOOLS) as Tool[]).find((t) => TOOLS[t].model === modelLabel)
