/** 不经过打包，直接核对引用拆分：中文引用可以去掉，邮箱里的 @ 要留下。 */
function splitPrompt(text, refs) {
  const names = refs.map((r) => r.name).sort((a, b) => b.length - a.length)
  const out = []
  let plain = ''
  for (let i = 0; i < text.length; ) {
    const name = text[i] === '@' ? names.find((t) => text.startsWith(t, i + 1)) : undefined
    if (!name) {
      plain += text[i++]
      continue
    }
    if (plain) out.push(plain)
    plain = ''
    out.push({ name })
    i += name.length + 1
  }
  if (plain) out.push(plain)
  return out
}
const refs = [{ name: '参考图1' }]
const text = (pieces) => pieces.filter((p) => typeof p === 'string').join('').trim()
const cases = [
  ['把@参考图1的衣服换成黑裙', '把的衣服换成黑裙'],
  ['把招牌改成 hello@example.com', '把招牌改成 hello@example.com'],
  ['@参考图1', ''],
]
const fail = cases.filter(([input, want]) => text(splitPrompt(input, refs)) !== want)
if (fail.length) {
  console.error(fail)
  process.exit(1)
}
console.log('prompt checks passed')
