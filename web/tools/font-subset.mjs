/**
 * 重新生成标题字体子集与海报字形。新增画风名、弹窗标题时把用到的字加进 ui 再运行。
 * 依赖不进 package.json，用时临时安装：
 *   npm i --no-save subset-font opentype.js@1.3.4 @expo-google-fonts/zcool-xiaowei
 *   node tools/font-subset.mjs
 */
import fs from 'node:fs'
import subsetFont from 'subset-font'
import opentype from 'opentype.js'
const src = 'node_modules/@expo-google-fonts/zcool-xiaowei/400Regular/ZCOOLXiaoWei_400Regular.ttf'
// 固定标题用字：品牌、画风名、落款、面板标题
const ui = '画布工坊自然人像电商产品中文海报电影风景角色设定水墨暗笔动漫头像动漫风景MOSS 通用预设人品报影角墨颜野苔问克快QwenKleinZ-Image快速账号管理修改密码存为模板信息我的作品任务画风助手 AI·个人模型设置系统渠道与全局高级节点编辑器快捷创作即将支持参考图文本分镜生图卡0123456789'
fs.writeFileSync('src/styles/xiaowei-subset.woff2', await subsetFont(fs.readFileSync(src), [...new Set(ui)].join(''), { targetFormat: 'woff2' }))
fs.mkdirSync('public/licenses', { recursive: true })
fs.copyFileSync('node_modules/@expo-google-fonts/zcool-xiaowei/LICENSE_FONT', 'public/licenses/ZCOOLXiaoWei-OFL.txt')
// 海报用字：直接转成矢量轮廓，画进 SVG 时不依赖任何字体
const poster = '山雨月茶春可望听雨江南白渡夜寻茶记观山海清明集秋水长天'
const f = opentype.loadSync(src)
const out = {}
for (const c of new Set(poster)) {
  const g = f.charToGlyph(c)
  if (!g || g.index === 0) { console.log('missing', c); continue }
  out[c] = g.getPath(0, 860, 1000).toPathData(0)
}
fs.writeFileSync('src/art/glyphs.ts', '// 海报用字的矢量轮廓（1000×1000 字框），由 ZCOOL 小薇体（OFL 协议）导出\nexport const GLYPHS: Record<string, string> = ' + JSON.stringify(out, null, 0).replace(/","/g, '",\n  "') + '\n')
console.log(Object.keys(out).length, fs.statSync('src/styles/xiaowei-subset.woff2').size, fs.statSync('src/art/glyphs.ts').size)
