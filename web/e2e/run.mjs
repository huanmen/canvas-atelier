/**
 * 端到端检查：在真实浏览器里把核心交互走一遍，接口由 e2e/backend.mjs 按契约应答。
 * 用法：先 npm run build，再 npm run test:e2e
 * 只跑部分场景：node e2e/run.mjs 画布 连线
 * 找不到浏览器时用环境变量 CHROME_PATH 指定。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { startBackend, png } from './backend.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const shots = path.join(root, 'e2e', 'shots', `run-${Date.now()}`)
fs.mkdirSync(shots, { recursive: true })
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp', '.json': 'application/json' }
const mime = (p) => MIME[path.extname(p)] ?? 'application/octet-stream'
// 产物一次读进内存，避免磁盘速度影响结果
const files = new Map(fs.readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => {
  const full = path.join(f.parentPath, f.name)
  return ['/' + path.relative(dist, full).split(path.sep).join('/'), fs.readFileSync(full)]
}))

const found = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => p && fs.existsSync(p))
const browser = await chromium.launch({ executablePath: found, args: ['--no-sandbox'] })

const only = process.argv.slice(2)
const LANES = Number(process.env.E2E_LANES ?? 4)
const results = []
const problems = []
// 最耗时的“生成”排在最前，缩短总时间
const queue = []
/** user 为 null 时不登录，停在登录页；setup 在打开页面之前布置后端 */
const scenario = (name, fn, { width = 1440, height = 900, user = 'friend01', setup } = {}) => (!only.length || only.includes(name)) && queue.push({ name, start: () => run(name, fn, { viewport: { width, height }, user, setup }) })
async function run(name, fn, { viewport, user, setup }) {
  const t0 = Date.now()
  const be = await startBackend(files, mime)
  setup?.(be)
  const ctx = await browser.newContext({ viewport, acceptDownloads: true })
  if (user) await ctx.addCookies([{ name: 'studio', value: be.signIn(user), url: be.origin }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(9000)
  // 故意制造的失败会让浏览器自己打一行 4xx / 5xx
  page.on('console', (m) => m.type() === 'error' && !/\/(_studio|api)\//.test(m.location().url) && problems.push(`${name}: ${m.text()}`))
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`))
  page.on('request', (r) => !r.url().startsWith(be.origin) && !/^(data|blob|about):/.test(r.url()) && problems.push(`${name}: 外部请求 ${r.url()}`))
  const check = (label, ok, detail = '') => results.push({ name, label, ok: !!ok, detail })
  const shot = (f) => page.screenshot({ path: path.join(shots, `${f}.png`) })
  const ready = () => page.waitForSelector('[data-node-id]', { state: 'visible' })
  try {
    await page.goto(be.origin)
    if (user && !setup) await ready()
    await page.waitForTimeout(500)
    await fn({ page, check, shot, ctx, be, ready, data: user && be.users[user].data })
  } catch (e) {
    check('场景中断', false, String(e.message).split('\n').slice(0, 3).join(' '))
    await shot(`FAIL-${name}`).catch(() => {})
  }
  await ctx.close()
  be.close()
  console.log(`${name} 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`)
}

const node = (page, type) => page.locator(`[data-node-type="${type}"]`)
const center = async (loc) => {
  const b = await loc.boundingBox()
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
const worldOf = (page) => page.getByTestId('world').evaluate((e) => e.style.transform)
/** 等画布移动的动画停稳：连续 250 毫秒没有动 */
const settle = async (page) => { let last = '', since = Date.now(); while (Date.now() - since < 250) { const now = await worldOf(page); if (now !== last) { last = now; since = Date.now() } await page.waitForTimeout(40) } }
/** 画面描述的文字，引用标记写回 @名字 */
const promptOf = (box) => box.evaluate((e) => [...e.childNodes].map((n) => (n.dataset?.ref ? `@${n.dataset.name}` : n.nodeName === 'BR' ? '' : n.textContent)).join(''))
const edges = (page) => page.locator('[data-edge]').count()
/** 等到条件成立；超时返回 false，由 check 报告 */
const until = async (fn, ms = 6000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((ok) => setTimeout(ok, 60))) if (await fn()) return true
  return false
}
/** 给参考图卡放一张图 */
const putImage = async (ref, w = 600, h = 450, seed = 3) => {
  await ref.locator('input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png(w, h, seed) })
  await ref.getByRole('button', { name: '换图' }).waitFor()
}
const flowTile = (page, name) => page.getByTestId('workflow').filter({ has: page.getByText(name, { exact: true }) })
/** 从左侧放一套工作流 */
const placeFlow = async (page, name) => {
  await page.getByRole('complementary', { name: '模板和工作流' }).getByRole('group', { name: '左侧内容' }).getByRole('button', { name: /^工作流/ }).click()
  await flowTile(page, name).click(); await page.waitForTimeout(550); await settle(page)
}
const newCanvas = async (page, from = '角色设定与分镜') => { await page.getByRole('button', { name: from, exact: true }).first().click(); await page.getByRole('button', { name: '新建空白画布' }).click(); await page.waitForTimeout(300) }
const typeIn = async (page, card, text) => { await card.getByLabel('画面描述').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(text) }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64')

scenario('登录', async ({ page, check, shot, be, ready }) => {
    const form = page.getByRole('button', { name: '登录', exact: true })
    check('未登录显示登录页', (await form.isVisible()) && (await page.getByTestId('stage').count()) === 0); await shot('login')
    check('没有演示账号切换', !/视角|演示|切换到/.test(await page.locator('body').innerText()))
    check('没填完不能登录', await form.isDisabled())
    await page.getByLabel('用户名').fill('friend01'); await page.getByLabel('密码').fill('wrong'); await form.click()
    check('密码不对显示服务器给的原因', await until(() => page.getByText('用户名或密码不对').isVisible())); await shot('login-error')
    await page.getByLabel('密码').fill('pw-friend'); await page.keyboard.press('Enter'); await ready()
    check('登录后直接进入画布', await page.getByTestId('stage').isVisible()); check('显示名来自服务器', await page.getByLabel('账号：朋友01').isVisible())
    check('密码没有写进浏览器存储', !(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).includes('pw-friend'))
    await page.reload(); await ready(); check('刷新后仍是登录状态', true)
    await node(page, 'text').getByLabel('文本内容').fill('退出前刚写的字')
    await page.getByLabel('账号：朋友01').click(); await page.getByRole('button', { name: '退出登录' }).click(); await form.waitFor()
    check('退出后回到登录页', be.sent('POST', '/_studio/auth/logout').length === 1); check('退出前先存好改动', be.users.friend01.data.canvases.get('friend01-c1').nodes[0].text === '退出前刚写的字')
    await page.reload(); await form.waitFor(); check('退出后刷新仍在登录页', true)
    // 换账号：看不到前一个人的内容
    await page.getByLabel('用户名').fill('admin'); await page.getByLabel('密码').fill('pw-admin'); await form.click(); await ready()
    check('不同账号互不影响', (await node(page, 'text').getByLabel('文本内容').inputValue()).startsWith('雨后的江南'))
  }, { user: null })

scenario('登录过期', async ({ page, check, be, ready, shot }) => {
    await page.waitForTimeout(1200); await node(page, 'text').getByLabel('文本内容').fill('过期时写的字'); be.expireAll()
    await page.getByText('登录已过期，请重新登录').waitFor({ timeout: 12000 }); await shot('expired')
    check('过期时没存上的字不算已保存', be.users.friend01.data.canvases.get('friend01-c1').nodes[0].text !== '过期时写的字')
    await page.getByLabel('用户名').fill('friend01'); await page.getByLabel('密码').fill('pw-friend'); await page.keyboard.press('Enter'); await ready()
    check('重新登录后改动还在', (await node(page, 'text').getByLabel('文本内容').inputValue()) === '过期时写的字')
    check('并且继续保存', await until(() => be.users.friend01.data.canvases.get('friend01-c1').nodes[0].text === '过期时写的字'))
  })

scenario('账号管理', async ({ page, check, shot, be, ctx }) => {
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    await page.getByLabel('账号：管理员').click(); check('菜单显示今天用量', await until(async () => /今天共享显卡\s*6 张，不限/.test(await page.getByTestId('quota').innerText()))); await shot('user-menu')
    await page.getByRole('button', { name: '账号管理' }).click(); const dlg = page.getByRole('dialog', { name: '账号管理' }); const row = (name) => dlg.getByTestId('member').filter({ hasText: name }); const sent = (method) => be.sent(method, '/_studio/admin/').at(-1)
    check('列出全部成员', await until(async () => (await dlg.getByTestId('member').count()) === 3)); await page.waitForTimeout(250); await shot('members')
    check('管理员自己不能停用和删除', (await row('管理员').getByRole('button').allInnerTexts()).join() === '改名')
    check('宽屏不用横向滚动', await dlg.locator('.overflow-x-auto').evaluate((e) => e.scrollWidth <= e.clientWidth))
    // 限额
    const gpu = dlg.getByLabel('朋友01 每天共享显卡张数'); check('显示现在的限额', (await gpu.inputValue()) === '30'); await gpu.fill('50'); await gpu.press('Enter')
    check('改限额', await until(() => be.members[1].gpuDaily === 50) && JSON.stringify(sent('PUT').body) === '{"gpuDaily":50}'); check('说明已保存', await until(() => dlg.getByText('朋友01 的限额已保存').isVisible()))
    await gpu.fill(''); await gpu.press('Tab'); check('留空表示不限', await until(() => be.members[1].gpuDaily === null))
    const writes = be.sent('PUT', '/_studio/admin/').length; await gpu.fill('abc'); await gpu.press('Enter'); check('填错有提示并换回原值', await until(async () => (await dlg.getByRole('alert').innerText()).includes('0 或更大的整数')) && await until(async () => (await gpu.inputValue()) === '') && be.sent('PUT', '/_studio/admin/').length === writes)
    await gpu.fill('7'); await gpu.press('Escape'); await page.waitForTimeout(200); check('按 Esc 只放弃这一格', (await dlg.isVisible()) && (await gpu.inputValue()) === '' && be.sent('PUT', '/_studio/admin/').length === writes)
    const month = dlg.getByLabel('每月总额度'); check('显示本月用量', (await dlg.innerText()).includes('12.5')); await month.fill('0'); await month.press('Enter'); check('每月总额度不能填 0', await until(async () => (await month.inputValue()) === '150') && be.monthly.limit === 150); await month.fill('120'); await month.press('Enter'); check('改每月总额度', await until(() => be.monthly.limit === 120))
    // 新增
    await dlg.getByRole('button', { name: '新增成员' }).click(); await dlg.getByLabel('登录名').fill('friend01'); await dlg.getByLabel('显示的名字').fill('小艾'); const pass = await dlg.getByLabel('新成员的密码').inputValue(); check('自动给出密码', /^[A-Za-z2-9]{10}$/.test(pass)); await shot('member-new')
    await dlg.getByRole('button', { name: '新增', exact: true }).click(); check('重名说明原因，填的内容还在', await until(() => dlg.getByText('这个登录名已经有人用了').isVisible()) && (await dlg.getByLabel('显示的名字').inputValue()) === '小艾')
    await dlg.getByLabel('登录名').fill('amy'); await dlg.getByRole('button', { name: '新增', exact: true }).click(); check('新增成员', await until(async () => (await dlg.getByTestId('member').count()) === 4)); check('发送的内容', JSON.stringify(sent('POST').body) === JSON.stringify({ username: 'amy', name: '小艾', password: pass, gpuDaily: 30, apiDaily: 10 }), JSON.stringify(sent('POST').body))
    await dlg.getByRole('button', { name: '复制登录信息' }).click(); check('可以复制登录信息', await until(async () => (await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))).includes(`密码：${pass}`)))
    // 改名、重置密码、停用
    await dlg.getByLabel('改名 小艾').click(); await dlg.getByLabel('新名字').fill('艾米'); await page.keyboard.press('Enter'); check('改名', await until(() => row('艾米').isVisible()))
    await dlg.getByLabel('重置密码 艾米').click(); await dlg.getByLabel('新密码').fill('brand-new-1'); await shot('member-password'); await dlg.getByRole('button', { name: '重置密码', exact: true }).click(); check('重置密码', await until(() => dlg.getByText('新密码是 brand-new-1').isVisible()) && sent('PUT').body.password === 'brand-new-1')
    await dlg.getByLabel('停用 艾米').click(); check('停用', await until(async () => (await row('艾米').getAttribute('data-status')) === 'disabled')); await dlg.getByLabel('启用 艾米').click(); check('启用', await until(async () => (await row('艾米').getAttribute('data-status')) === 'active'))
    // 删除、恢复、清除
    await dlg.getByLabel('删除 朋友01').click(); check('删除前说明后果', await dlg.getByText('马上不能登录').isVisible()); check('先不删除', be.sent('DELETE', '/_studio/admin/').length === 0); await dlg.getByRole('button', { name: '删除账号' }).click()
    check('删除后留在已删除里', await until(async () => (await row('朋友01').getAttribute('data-status')) === 'deleted') && await dlg.getByText('已删除，作品还留着', { exact: true }).isVisible()); await shot('member-deleted')
    await dlg.getByLabel('恢复 朋友01').click(); check('可以恢复', await until(async () => (await row('朋友01').getAttribute('data-status')) === 'active'))
    await dlg.getByLabel('删除 朋友01').click(); await dlg.getByRole('button', { name: '删除账号' }).click(); await dlg.getByLabel('清除作品 朋友01').click(); check('清除前写明数量', await dlg.getByText('1 个画布、6 张成图').isVisible()); await shot('member-purge'); await dlg.getByRole('button', { name: '永久清除' }).click(); check('清除后不再列出', await until(async () => (await row('朋友01').count()) === 0) && sent('DELETE').path.endsWith('/friend01/data'))
    be.fail['PUT /_studio/admin'] = { status: 502, message: '显卡网关没有回应，请稍后再试' }; const f2 = dlg.getByLabel('朋友02 每天共享显卡张数'); await f2.fill('9'); await f2.press('Enter'); check('没办成时说明原因并换回', await until(() => dlg.getByText('显卡网关没有回应').isVisible()) && await until(async () => (await f2.inputValue()) === '30'))
    check('密码没有写进浏览器存储', !(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).includes('brand-new-1'))
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); check('关闭弹窗', await until(async () => (await dlg.count()) === 0))
  }, { user: 'admin' })

scenario('账号管理读取失败', async ({ page, check, be, shot }) => {
    be.fail['GET /_studio/admin/members'] = { status: 502, message: '登录服务没有回应，请稍后再试' }; be.fail['GET /_studio/quota'] = { status: 500, message: 'x' }
    await page.getByLabel('账号：管理员').click(); await page.waitForTimeout(300); check('用量读不到就不显示', (await page.getByTestId('quota').count()) === 0); await page.getByRole('button', { name: '账号管理' }).click(); const dlg = page.getByRole('dialog', { name: '账号管理' })
    check('说明原因', await until(() => dlg.getByText('登录服务没有回应').isVisible())); check('不显示空名单', (await dlg.getByRole('table').count()) === 0 && (await dlg.getByRole('button', { name: '新增成员' }).count()) === 0)
    be.fail = {}; be.monthly = null; await dlg.getByRole('button', { name: '再试一次' }).click(); check('重试后读到', await until(async () => (await dlg.getByTestId('member').count()) === 3)); check('用量读不到时如实说', await dlg.getByText('暂时读不到显卡本月用量').isVisible()); await page.waitForTimeout(200); await shot('members-narrow')
  }, { user: 'admin', width: 900 })

scenario('修改密码', async ({ page, check, shot, be, ready }) => {
    await page.getByLabel('账号：朋友01').click(); check('成员看不到账号管理', (await page.getByRole('button', { name: '账号管理' }).count()) === 0); check('成员看得到自己的限额', await until(async () => /3 \/ 30 张/.test(await page.getByTestId('quota').innerText())))
    await page.getByRole('button', { name: '修改密码' }).click(); const dlg = page.getByRole('dialog', { name: '修改密码' }); const go = dlg.getByRole('button', { name: '修改密码' }); const fill = async (a, b, c) => { await dlg.getByLabel('当前密码').fill(a); await dlg.getByLabel('新密码', { exact: true }).fill(b); await dlg.getByLabel('再填一次新密码').fill(c); await go.click() }
    await fill('pw-friend', 'short', 'short'); check('太短不发送', await dlg.getByText('新密码至少 8 位').isVisible()); await fill('pw-friend', 'long-enough', 'long-enougH'); check('两次不一样不发送', await dlg.getByText('两次填的新密码不一样').isVisible() && be.sent('POST', '/_studio/auth/password').length === 0)
    await fill('wrong', 'long-enough', 'long-enough'); check('当前密码不对时不会被踢出去', await until(() => dlg.getByText('当前密码不正确').isVisible()) && await page.getByTestId('stage').isVisible()); await page.waitForTimeout(250); await shot('password')
    await fill('pw-friend', 'long-enough', 'long-enough'); check('改好后回到登录页并说明', await until(() => page.getByText('密码改好了，请用新密码登录').isVisible()) && (await page.getByTestId('stage').count()) === 0); await shot('password-done')
    await page.getByLabel('用户名').fill('friend01'); await page.getByLabel('密码').fill('long-enough'); await page.keyboard.press('Enter'); await ready(); check('新密码能登录', true)
  })

const refused = (name, setup, text) => scenario(name, async ({ page, check, shot, be, ready }) => {
    check('说明原因', await until(() => page.getByRole('alert').getByText(text).isVisible()), await page.locator('body').innerText())
    check('不拿示例内容顶替', (await page.locator('[data-node-id]').count()) === 0 && (await page.getByTestId('stage').count()) === 0); await shot(name)
    be.fail = {}; await page.getByRole('button', { name: '再试一次' }).click(); await ready(); check('恢复后能重试进入', true)
  }, { setup })
refused('没有后端', (be) => (be.fail['GET /_studio/auth/session'] = { html: true }), '画布服务可能还没有启动')
refused('画布读取失败', (be) => (be.fail['GET /_studio/canvases'] = { status: 500, message: '画布数据库暂时打不开' }), '画布数据库暂时打不开')

scenario('部分失败', async ({ page, check, shot, be, data, ready }) => {
    await ready()
    await page.getByRole('button', { name: '我的作品' }).first().click(); check('作品读取失败有说明', await until(() => page.getByRole('alert').getByText('作品服务坏了').isVisible())); check('不显示“还没有作品”', (await page.getByText('还没有作品').count()) === 0); await shot('works-failed')
    be.fail['GET /_studio/works'] = null; await page.getByRole('complementary', { name: '我的作品' }).getByRole('button', { name: '重试' }).click(); check('重试后读到作品', await until(async () => (await page.getByTestId('work').count()) === 3)); await page.getByLabel('关闭我的作品').click()
    check('显卡状态读不到时如实显示', (await page.getByTestId('gpu-pill').getAttribute('data-state')) === 'unknown' && (await page.getByTestId('gpu-pill').innerText()).includes('显卡状态没有读到'))
    await page.getByRole('tab', { name: '设置' }).click(); await page.getByRole('group', { name: '设置分类' }).getByRole('button', { name: '提示词模板' }).click()
    await page.getByRole('checkbox', { name: '文案润色', exact: true }).click(); await page.waitForTimeout(1200)
    check('没读到已有勾选时不会覆盖服务器', be.sent('PUT', '/_studio/templates').length === 0 && data.templates.join() === 'builtin-translator')
    be.fail = {}; await page.getByRole('region', { name: '提示词模板' }).getByRole('button', { name: '重试' }).click(); check('重试后显示原来的勾选', await until(() => page.getByRole('checkbox', { name: '中英互译', exact: true }).isChecked()))
    // 保存失败
    be.fail['PUT /_studio/canvases'] = { status: 503, message: '磁盘满了' }
    await node(page, 'text').getByLabel('文本内容').fill('存不上的字'); check('保存失败有常驻提示', await until(() => page.getByRole('button', { name: '改动没保存' }).isVisible(), 15000)); check('提示里有原因', await page.getByText('改动还没有保存：磁盘满了').isVisible()); await shot('save-failed')
    be.fail = {}; await page.getByRole('button', { name: '改动没保存' }).click(); check('重试后存好，提示消失', await until(async () => data.canvases.get('friend01-c1').nodes[0].text === '存不上的字' && (await page.getByRole('button', { name: '改动没保存' }).count()) === 0))
  }, { setup: (be) => { be.users.friend01.data.templates = ['builtin-translator']; be.fail = { 'GET /_studio/works': { status: 500, message: '作品服务坏了' }, 'GET /_studio/gpu': { status: 502, message: '显卡服务没响应' }, 'GET /_studio/templates': { status: 500, message: '模板读不到' } } } })

scenario('画布', async ({ page, check, shot }) => {
    await shot('light')
    const w0 = await worldOf(page)
    await page.mouse.move(330, 860); await page.mouse.move(640, 80); await page.mouse.down(); await page.mouse.move(700, 120, { steps: 4 }); await page.mouse.up()
    check('拖动空白处平移', (await worldOf(page)) !== w0)
    const z0 = await page.getByTestId('zoom').innerText()
    await page.mouse.move(560, 100)
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 120)
    await page.waitForTimeout(100)
    check('滚轮缩放', (await page.getByTestId('zoom').innerText()) !== z0)
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 120)
    await page.waitForTimeout(100)
    check('最小 20%', (await page.getByTestId('zoom').innerText()) === '20%')
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -120)
    await page.waitForTimeout(100)
    check('最大 180%', (await page.getByTestId('zoom').innerText()) === '180%')
    await page.getByLabel('适应画布').click(); await settle(page)
    const b = await node(page, 'gen').boundingBox()
    check('适应画布后卡片完整可见', b.x > 264 && b.x + b.width < 1108 && b.y > 52 && b.y + b.height < 900, JSON.stringify(b))
    // 拖卡片，连线与小地图跟随
    const d0 = await page.locator('[data-edge] path').nth(1).getAttribute('d')
    const m0 = await page.locator('[data-mini]').first().getAttribute('x')
    const t = await node(page, 'text').boundingBox()
    await page.mouse.move(t.x + t.width - 40, t.y + t.height - 8); await page.mouse.down(); await page.mouse.move(t.x + t.width - 90, t.y + t.height - 40, { steps: 5 }); await page.mouse.up()
    check('拖卡片时连线跟随', (await page.locator('[data-edge] path').nth(1).getAttribute('d')) !== d0)
    check('小地图跟随', (await page.locator('[data-mini]').first().getAttribute('x')) !== m0)
    const w1 = await worldOf(page)
    const mm = await center(page.getByTestId('minimap')); await page.mouse.click(mm.x + 40, mm.y + 20)
    check('点小地图跳转', (await worldOf(page)) !== w1)
    const w2 = await worldOf(page); await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.down('Space'); await page.getByLabel('适应画布').click(); await page.keyboard.up('Space'); await page.waitForTimeout(450)
    check('按住空格时浮层按钮仍可点', (await worldOf(page)) !== w2)
    const g = await center(node(page, 'text')); const w3 = await worldOf(page); const n3 = await node(page, 'text').evaluate((e) => e.style.transform)
    await page.evaluate(() => document.activeElement?.blur())
    await page.keyboard.down('Space'); await page.mouse.move(g.x, g.y); await page.mouse.down(); await page.mouse.move(g.x + 50, g.y + 10, { steps: 3 }); await page.mouse.up(); await page.keyboard.up('Space')
    check('按住空格在卡片上也能平移', (await worldOf(page)) !== w3 && (await node(page, 'text').evaluate((e) => e.style.transform)) === n3)
  })

scenario('连线', async ({ page, check, shot }) => {
    const out = page.locator('[data-node-type="text"] [data-port="out"]')
    check('初始两条连线', (await edges(page)) === 2)
    await page.getByLabel('断开创意描述').click()
    check('标签上断开', (await edges(page)) === 1)
    const a = await center(out); const b = await center(node(page, 'gen').locator('[data-port="in"]'))
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x - 60, b.y + 40, { steps: 5 }); await shot('linking'); await page.mouse.move(b.x + 4, b.y, { steps: 3 }); await page.mouse.up()
    check('拖拽连接', (await edges(page)) === 2)
    await out.click(); check('点击进入连线状态', await page.getByText('选择要连接的卡片').isVisible())
    await node(page, 'gen').locator('[data-port="in"]').click()
    check('点击已连目标断开', (await edges(page)) === 1)
    await page.getByRole('button', { name: '撤销' }).last().click(); check('撤销断开', (await edges(page)) === 2)
    await out.click(); await node(page, 'ref').click({ position: { x: 100, y: 120 } })
    check('文本不能连参考图', (await edges(page)) === 2 && (await page.getByText('这张卡只能连到生图卡').isVisible()))
    await out.click(); await page.keyboard.press('Escape'); check('Esc 取消连线', !(await page.getByText('选择要连接的卡片').isVisible()))
    await page.locator('[data-edge-tag]').first().getByRole('button', { name: '断开连线' }).focus(); await page.keyboard.press('Enter')
    check('曲线中点断开', (await edges(page)) === 1)
    // 删除 + 撤销
    await node(page, 'ref').click({ position: { x: 150, y: 6 } }); await page.keyboard.press('Delete'); check('Delete 删除', (await node(page, 'ref').count()) === 0)
    await page.getByRole('button', { name: '撤销' }).last().click(); check('撤销删除', (await node(page, 'ref').count()) === 1)
  })

scenario('生成', async ({ page, check, shot, be, data, ready }) => {
    const pill = page.getByTestId('gpu-pill')
    await page.evaluate(() => { window.__seen = []; const el = document.querySelector('[data-testid=gpu-pill]'); new MutationObserver(() => window.__seen.at(-1) !== el.dataset.state && window.__seen.push(el.dataset.state)).observe(el, { attributes: true }) })
    check('初始休眠', (await pill.getAttribute('data-state')) === 'sleeping'); await pill.click(); check('没有演示切换', !/演示|预览/.test(await page.getByRole('dialog', { name: 'GPU 状态详情' }).innerText())); await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '开始生成' }).click()
    await page.getByRole('tab', { name: /我的任务/ }).click()
    check('任务列表出现排队', await until(() => page.locator('[data-testid=job][data-status=queued]').isVisible()))
    const sent = be.sent('POST', '/_studio/jobs')[0].body; const ref = data.canvases.get('friend01-c1').nodes[1].image.assetId
    check('提交的字段', JSON.stringify(sent) === JSON.stringify({ canvasId: 'friend01-c1', nodeId: 'n1', styleId: 'portrait', source: 'shared', ratio: '3:4', prompt: '雨后的江南石板桥，配色参考 第1张参考图「江南石桥」\n第1张参考图是「江南石桥」，参考强度 60%', references: [{ assetId: ref, weight: 60 }] }), JSON.stringify(sent))
    check('卡片显示唤醒', await until(() => page.getByTestId('job-progress').getByText('显卡准备').isVisible())); await shot('waking'); be.go('queued')
    check('卡片显示排队', await until(() => page.getByTestId('job-progress').getByText('排队').isVisible())); be.go('running')
    await page.locator('[data-testid=job-progress][data-status=running]').waitFor({ timeout: 12000 }); await shot('generating'); await until(async () => (await pill.getAttribute('data-state')) === 'generating'); be.go('done')
    await page.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 }); await page.waitForTimeout(900); await shot('done')
    await until(async () => (await pill.getAttribute('data-state')) === 'idle', 4000); const seen = await page.evaluate(() => window.__seen); check('顶部状态跟着服务器变', ['waking', 'queued', 'generating', 'idle'].every((s) => seen.includes(s)), seen.join('→'))
    const url = data.jobs[0].url; check('卡片显示服务器返回的图', (await node(page, 'gen').getByAltText('自然人像作品').getAttribute('src')) === `${url}?view=1`)
    check('画好有提醒', await page.getByText('画好了，已存入我的作品').isVisible()); check('任务标记完成', (await page.locator('[data-testid=job][data-status=done]').count()) === 3)
    const [dl] = await Promise.all([page.waitForEvent('download'), (async () => { await node(page, 'gen').getByRole('button', { name: '下载图片' }).click(); await page.getByRole('dialog', { name: '选择图片格式' }).getByRole('button', { name: /^PNG/ }).click() })()])
    const original = await page.evaluate(async (u) => (await (await fetch(u)).arrayBuffer()).byteLength, url); check('下载的就是原图', dl.suggestedFilename() === '自然人像.png' && fs.statSync(await dl.path()).size === original)
    await page.getByRole('button', { name: '设为参考图' }).click(); await page.waitForTimeout(500)
    check('连出参考图卡', (await node(page, 'ref').count()) === 2 && (await edges(page)) === 3)
    await page.getByRole('button', { name: '我的作品' }).first().click(); check('作品写入抽屉', (await page.getByTestId('work').count()) === 4)
    await page.waitForTimeout(500); await shot('works'); await until(() => data.canvases.get('friend01-c1').nodes.length === 4)
    await page.reload(); await ready()
    check('刷新后成图和新卡片仍在', (await page.getByRole('button', { name: '再画一张' }).isVisible()) && (await node(page, 'ref').count()) === 2)
    // 失败
    be.failJob = '画面描述没有通过检查'; await page.getByRole('button', { name: '再画一张' }).click(); await until(() => data.jobs[0].status === 'queued'); be.go('done')
    await page.getByTestId('gen-error').getByText('没有画成：画面描述没有通过检查').waitFor({ timeout: 16000 }); await shot('gen-failed'); check('失败显示中文原因，旧图还在', await node(page, 'gen').getByAltText('自然人像作品').isVisible())
    await page.getByRole('tab', { name: /我的任务/ }).click(); check('任务列表也有原因', await page.locator('[data-testid=job][data-status=failed]').getByText('画面描述没有通过检查').isVisible())
  })

scenario('提前开机', async ({ page, check, shot, be }) => {
    const pill = page.getByTestId('gpu-pill'); const box = page.getByRole('dialog', { name: 'GPU 状态详情' })
    await until(async () => (await pill.getAttribute('data-state')) === 'sleeping'); await page.waitForTimeout(800)
    check('打开网页不会自动开机', be.sent('POST', '/_studio/gpu/wake').length === 0 && be.power === null)
    await pill.click(); check('说明开机要多久', /开机要约 3 分钟/.test(await box.innerText()), await box.innerText()); check('写明空开的代价', /20 分钟没人画图会自动关.*1 个算力/.test(await box.innerText())); await shot('开机-休眠')
    be.fail['POST /_studio/gpu/wake'] = { status: 409, message: '这个月的显卡额度用完了' }; await box.getByRole('button', { name: '提前开机' }).click()
    check('开不了时说明原因', await until(() => page.getByText('这个月的显卡额度用完了').isVisible())); check('开不了可以再点', await until(() => box.getByRole('button', { name: '提前开机' }).isEnabled()))
    be.fail = {}; be.times = { readyInSec: 130, offInSec: null }; await box.getByRole('button', { name: '提前开机' }).click()
    check('点了就开机', await until(async () => (await pill.getAttribute('data-state')) === 'waking')); check('有提示', await page.getByText('正在开机，开好会提醒你').isVisible())
    check('顶部显示还要多久', /正在准备运行环境，还要约 2 分钟/.test(await pill.innerText()), await pill.innerText()); check('开着的时候没有开机按钮', (await box.getByRole('button', { name: '提前开机' }).count()) === 0); await page.waitForTimeout(3600); await shot('开机-开机中')
    be.power = 'idle'; be.times = { readyInSec: 0, offInSec: 1195 }
    check('开好了有提醒', await until(() => page.getByText('显卡开好了，现在提交马上就能画').isVisible())); check('显示多久后关机', await until(async () => /没人画图的话，关机还有\s*19:\d\d/.test(await box.innerText())), await box.innerText()); await shot('开机-开好')
    check('只开了一次', be.sent('POST', '/_studio/gpu/wake').length === 2); await page.waitForTimeout(2500); check('提醒只说一次', (await page.getByText('显卡开好了').count()) <= 1)
    be.power = 'waking'; be.times = {}; await until(async () => (await pill.getAttribute('data-state')) === 'waking', 10000); check('没有估计时照旧显示百分比', /20%/.test(await pill.innerText()))
  }, { setup: (be) => { be.times = { readyInSec: 160, offInSec: null } } })

scenario('开机失败', async ({ page, check, be }) => {
    const pill = page.getByTestId('gpu-pill'); await pill.click(); be.power = 'waking'; await page.getByRole('button', { name: '提前开机' }).click()
    check('别人先开了也说明', await until(() => page.getByText('已经有人在开机了').isVisible())); await until(async () => (await pill.getAttribute('data-state')) === 'waking')
    be.power = null; check('没开成会说', await until(() => page.getByText('显卡没有开成，请稍后再试').isVisible())); check('可以再开', await until(() => page.getByRole('button', { name: '提前开机' }).isEnabled()))
  })

scenario('显卡用不了', async ({ page, check, shot, be, data }) => {
    const pill = page.getByTestId('gpu-pill'); const g = node(page, 'gen').first(); const lock = g.getByTestId('gpu-locked'); const box = page.getByRole('dialog', { name: 'GPU 状态详情' })
    check('顶部说明用不了', await until(async () => (await pill.getAttribute('data-state')) === 'unavailable') && /显卡暂时用不了/.test(await pill.innerText()), await pill.innerText())
    await pill.click(); check('详情写明原因和多久后再试', /谷歌那边暂时没有空闲的显卡，约 4 分钟后再试[\s\S]*你自己的接口照常能画/.test(await box.innerText()), await box.innerText()); check('等货时没有开机按钮', (await box.getByRole('button', { name: '提前开机' }).count()) === 0); await shot('用不了-详情'); await page.keyboard.press('Escape')
    check('用显卡的卡片说明原因，不能提交', await lock.isVisible() && /共享显卡现在用不了：谷歌那边暂时没有空闲的显卡/.test(await lock.innerText()) && (await g.getByRole('button', { name: '开始生成' }).count()) === 0, await lock.innerText())
    await g.getByRole('button', { name: '生图模型：Krea 2' }).click(); const menu = page.getByRole('dialog', { name: '选择生图模型' }); const [shared, open] = [menu.getByRole('group', { name: '共享显卡' }).getByRole('button'), menu.getByRole('group', { name: '公益模型' }).getByRole('button')]
    check('显卡上的模型全锁住', (await shared.count()) === 7 && (await shared.evaluateAll((l) => l.every((b) => b.disabled)))); check('能用的排在前面', (await open.first().boundingBox()).y < (await shared.first().boundingBox()).y); check('公益模型都能选', (await open.count()) === 2 && (await open.evaluateAll((l) => l.every((b) => !b.disabled)))); await shot('用不了-选模型'); await page.keyboard.press('Escape')
    // 画布照常：改描述、加卡片、放模板
    const words = g.getByRole('textbox', { name: '画面描述' }); await words.press('Control+End'); await words.pressSequentially('，有雪山'); check('照样能改描述', /有雪山/.test(await promptOf(words))); const n = await page.locator('[data-node-id]').count(); await page.getByRole('toolbar', { name: '快捷工具' }).getByRole('button', { name: '参考图' }).click(); check('照样能加卡片', await until(async () => (await page.locator('[data-node-id]').count()) === n + 1))
    // 一键换成外部模型，照样出图
    await lock.getByRole('button', { name: /^改用 公益 gpt-image-2.6-flare/ }).click(); check('换了模型就能画', await until(() => g.getByRole('button', { name: '开始生成' }).isEnabled())); await g.getByRole('button', { name: '开始生成' }).click()
    check('提交给外部接口', await until(() => be.sent('POST', '/_studio/jobs')[0]?.body.source === 'ch_public_image_a::gpt-image-2.6-flare'), JSON.stringify(be.sent('POST', '/_studio/jobs')[0]?.body)); be.go('done'); await g.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 })
    const lift = node(page, 'gen').filter({ has: page.getByRole('group', { name: '放大倍数' }) }); await g.locator('img[alt$="作品"]').first().click(); await page.getByRole('menu', { name: '图片' }).getByRole('button', { name: '等比放大' }).click(); await settle(page); check('放大卡能接上，但锁着', await lift.getByText(/只能用共享显卡，现在用不了/).isVisible() && !(await lift.getByRole('button', { name: '开始放大' }).count())); await shot('用不了-外部出图')
    // 有一次没读到状态，不能当成恢复了
    be.fail['GET /_studio/gpu'] = { status: 500, message: '坏了' }; const asked = be.sent('GET', '/_studio/gpu').length; await comeBack(page); await until(() => be.sent('GET', '/_studio/gpu').length > asked); await page.waitForTimeout(500); check('状态没读到时继续锁着', (await pill.getAttribute('data-state')) === 'unavailable' && !(await lift.getByRole('button', { name: '开始放大' }).count())); be.fail = {}
    // 恢复后不用刷新
    be.down = null; check('显卡能用了自动解锁', await until(async () => (await pill.getAttribute('data-state')) === 'sleeping' && (await lift.getByRole('button', { name: '开始放大' }).count()) === 1, 12000)); await g.getByRole('button', { name: /^生图模型：/ }).click(); await menu.getByRole('button', { name: 'Krea 2' }).click(); check('可以换回显卡', await until(() => g.getByRole('button', { name: '再画一张' }).isEnabled()))
    // 排着队时没货：任务留着，也可以取消
    await g.getByRole('button', { name: '再画一张' }).click(); await until(() => data.jobs[0].source === 'shared' && data.jobs[0].status === 'queued'); be.down = { reason: '谷歌那边暂时没有空闲的显卡', retryInSec: 0 }; const wait = page.getByTestId('job-progress'); check('排队的卡片说明在等显卡', await until(async () => /等显卡[\s\S]*正在再试/.test(await wait.innerText())), await wait.innerText())
    await page.getByRole('tab', { name: /我的任务/ }).click(); check('任务列表也说明', await until(() => page.getByTestId('job').first().getByText(/等显卡：谷歌那边暂时没有空闲/).isVisible())); await shot('用不了-排队'); await g.getByRole('button', { name: '取消排队' }).click(); check('取消后可以换模型', await until(() => lock.isVisible()))
    // 连着没开成：可以自己再开一次
    be.down = { reason: '连续几次没有开成', canWake: true }; await until(async () => { await pill.click(); const ok = await box.getByRole('button', { name: '提前开机' }).isVisible(); if (!ok) await page.keyboard.press('Escape'); return ok }, 12000); await box.getByRole('button', { name: '提前开机' }).click(); check('可以手动再开一次', await until(async () => (await pill.getAttribute('data-state')) === 'waking'))
  }, { setup: (be) => { be.down = { reason: '谷歌那边暂时没有空闲的显卡', retryInSec: 240 } } })

scenario('显卡用不了又没有接口', async ({ page, check, be, ready }) => {
    await ready(); const lock = page.getByTestId('gpu-locked').first(); check('没有可用模型时带去设置', await until(() => lock.getByRole('button', { name: '去设置里勾选生图模型' }).isVisible())); await lock.getByRole('button', { name: '去设置里勾选生图模型' }).click(); check('打开了设置', await until(() => page.getByRole('tab', { name: '设置' }).evaluate((e) => e.getAttribute('aria-selected') === 'true')))
  }, { setup: (be) => { be.down = { reason: '这个月的显卡额度用完了，下个月 1 号恢复。急用请找管理员' }; for (const c of be.users.friend01.data.channels) for (const m of c.models) if (m.kind === 'image') m.enabled = false } })

scenario('预计时间', async ({ page, check, shot, be, data }) => {
    const box = page.getByTestId('job-progress'); const row = page.locator('[data-testid=job]').first(); const has = (re) => until(async () => re.test(await box.innerText()))
    be.waits = () => ({ ahead: 2, etaSec: 200, late: false }); await page.getByRole('button', { name: '开始生成' }).click(); await page.getByRole('tab', { name: /我的任务/ }).click()
    check('开机时显示还要多久', await has(/显卡准备[\s\S]*还要约 3 分钟/), await box.innerText()); check('任务列表也有', await until(async () => /载入画风模型，还要约 3 分钟/.test(await row.innerText())), await row.innerText()); await shot('预计-开机')
    be.go('queued'); check('排队时说前面几个', await has(/排队，前面还有 2 个[\s\S]*还要约 3 分钟/), await box.innerText()); check('任务列表说前面几个', await until(async () => /排队中，前面还有 2 个，还要约 3 分钟/.test(await row.innerText())), await row.innerText())
    be.waits = () => ({ ahead: 0, etaSec: 44, late: false, download: { done: 4.12, total: 12.2 } }); be.go('running'); check('第一次用的模型显示下载进度', await has(/正在下载模型 4.1\/12.2 GB[\s\S]*还要不到 1 分钟/), await box.innerText()); await shot('预计-下载模型')
    be.waits = () => ({ ahead: 0, etaSec: 8, late: false }); check('快好了', await has(/还要几秒/)); check('任务列表显示时间', await until(async () => /还要几秒/.test(await row.innerText())))
    be.waits = () => ({ ahead: 0, etaSec: 5, late: true }); check('超时了如实说', await has(/比平时慢一点，还在画/)); be.waits = () => null; check('没有估计就不写', await until(async () => (await box.getByTestId('time-left').allInnerTexts()).join('') === ''))
    be.go('done'); await page.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 })
    // 一次出几张：说的是全部画完
    be.waits = (j, i) => ({ ahead: i, etaSec: 60 + i * 60, late: false }); await page.getByRole('group', { name: '一次出几张' }).getByRole('button', { name: '4 张' }).click(); await page.getByRole('button', { name: '再画 4 张' }).click(); check('几张一起算', await has(/还要约 4 分钟/), await box.innerText()); await shot('预计-四张')
    // 外部接口：没有显卡队列，只看它自己的估计
    be.go('done'); await until(async () => (await box.count()) === 0); be.waits = () => null; be.go('queued'); data.jobs.unshift({ id: 'ext', canvasId: 'friend01-c1', nodeId: 'x', styleId: 'portrait', source: 'ch::m', ratio: '1:1', prompt: '外部接口', status: 'queued', progress: 0, etaSec: 25, late: false, createdAt: Date.now(), finishedAt: null })
    await page.reload(); await page.getByRole('tab', { name: /我的任务/ }).click(); check('外部接口也有时间', await until(async () => /还要不到 1 分钟/.test(await row.innerText())), await row.innerText())
  })

const fakeNotify = (page, start = 'default', answer = 'granted') => page.addInitScript(([start, answer]) => {
  window.__notes = []
  window.Notification = class { static get permission() { return localStorage.getItem('__perm') ?? start } static async requestPermission() { localStorage.setItem('__perm', answer); return answer } constructor(title, o) { this.title = title; this.o = o; window.__notes.push(this) } close() { this.closed = true } }
}, [start, answer])
scenario('完成通知', async ({ page, check, shot, be, ready }) => {
    await fakeNotify(page); await page.reload(); await ready(); const notes = () => page.evaluate(() => window.__notes.map((n) => n.title)); const look = (away) => page.evaluate((away) => { document.hasFocus = () => !away }, away)
    const box = page.getByTestId('job-progress'); await page.getByTestId('gpu-pill').click(); await page.getByRole('switch', { name: '画好后弹出系统通知' }).click()
    check('点了才问浏览器，允许后生效', await until(() => page.getByText('好，画好后会弹出系统通知').isVisible())); await page.keyboard.press('Escape'); await page.getByRole('button', { name: '开始生成' }).click(); await box.waitFor()
    await look(false); be.go('done'); await page.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 }); check('正看着页面时不弹', (await notes()).length === 0)
    await look(true); await page.getByRole('group', { name: '一次出几张' }).getByRole('button', { name: '4 张' }).click(); await page.getByRole('button', { name: '再画 4 张' }).click(); await box.waitFor(); be.finishSome(2); await page.waitForTimeout(2600); check('没画完先不弹', (await notes()).length === 0, String(await notes()))
    be.go('done'); check('四张画完只弹一次', await until(async () => (await notes()).length === 1)); check('写明画好了几张', /4 张都画好了/.test((await notes())[0]), String(await notes()))
    await page.evaluate(() => window.__notes[0].onclick()); check('点通知回到卡片', await page.evaluate(() => window.__notes[0].closed)); await page.waitForTimeout(400)
    be.failJob = '画面描述没有通过检查'; await page.getByRole('group', { name: '一次出几张' }).getByRole('button', { name: '1 张' }).click(); await page.getByRole('button', { name: '再画一张' }).click(); await box.waitFor(); be.go('done'); check('没画成也说', await until(async () => /没有画成：画面描述没有通过检查/.test((await notes())[1] ?? '')), String(await notes()))
    await page.reload(); await ready(); await page.getByTestId('gpu-pill').click(); const sw = page.getByRole('switch', { name: '画好后弹出系统通知' }); check('刷新后还开着', (await sw.getAttribute('aria-checked')) === 'true'); await shot('通知-开关'); await sw.click(); check('可以关掉', await until(async () => (await sw.getAttribute('aria-checked')) === 'false')); await sw.click(); check('可以再打开', await until(async () => (await sw.getAttribute('aria-checked')) === 'true'))
  })
scenario('通知被拦', async ({ page, check, ready }) => {
    await fakeNotify(page, 'default', 'denied'); await page.reload(); await ready(); await page.getByTestId('gpu-pill').click(); const sw = page.getByRole('switch', { name: '画好后弹出系统通知' }); await sw.click()
    check('说明怎么放开', await until(() => page.getByText('浏览器拦住了通知').isVisible())); check('开关不能再点', await sw.isDisabled())
  })

/** 切回页面：前端会马上再问一次 */
const comeBack = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
scenario('迟到的显卡状态', async ({ page, check, be }) => {
    const pill = page.getByTestId('gpu-pill'); const state = () => pill.getAttribute('data-state'); const asked = () => be.sent('GET', '/_studio/gpu').length
    await until(async () => (await state()) === 'sleeping'); await pill.click()
    // 开机前问的那次，开机后才回来：不能当成没开成
    be.late['GET /_studio/gpu'] = 1500; const n = asked(); await comeBack(page); await until(() => asked() > n); be.late = {}
    await page.getByRole('button', { name: '提前开机' }).click(); await until(async () => (await state()) === 'waking')
    await page.waitForTimeout(2000); check('开机前问的结果不算数', (await page.getByText('显卡没有开成').count()) === 0 && (await state()) === 'waking', await state())
    be.power = 'idle'; check('开好照样提醒', await until(() => page.getByText('显卡开好了').isVisible()))
    // 上一个账号问的，换账号后才回来
    await page.keyboard.press('Escape'); be.late['GET /_studio/gpu'] = 6000; const m = asked(); await comeBack(page); await until(() => asked() > m); be.late = {}; const t = Date.now()
    await page.getByLabel('账号：朋友01').click(); await page.getByRole('button', { name: '退出登录' }).click(); be.power = null
    await page.getByLabel('用户名').fill('admin'); await page.getByLabel('密码').fill('pw-admin'); await page.keyboard.press('Enter'); await page.getByTestId('stage').waitFor()
    check('换了账号', await until(async () => (await state()) === 'sleeping')); check('换账号比旧结果先完成', Date.now() - t < 5500, `${Date.now() - t}`)
    let mixed = false; while (Date.now() - t < 7000) { mixed ||= (await state()) !== 'sleeping'; await page.waitForTimeout(80) }; check('上一个账号的结果不算数', !mixed)
  })

scenario('通知不重不漏', async ({ page, check, be, data, ready }) => {
    await fakeNotify(page, 'granted'); await page.addInitScript(() => localStorage.setItem('canvas_notify', '1')); await page.reload(); await ready(); await page.evaluate(() => { document.hasFocus = () => false }); const notes = () => page.evaluate(() => window.__notes.map((n) => n.title))
    const box = page.getByTestId('job-progress'); const asked = () => be.sent('GET', '/_studio/jobs').length
    await page.getByRole('button', { name: '开始生成' }).click(); await box.waitFor(); await until(() => data.jobs.length)
    be.go('done'); be.late['GET /_studio/jobs'] = 1200; for (let i = 0; i < 3; i++) { const n = asked(); await comeBack(page); await until(() => asked() > n) }; be.late = {}
    await page.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 }); await page.waitForTimeout(1500); check('同时问了几次也只弹一次', (await notes()).length === 1, String(await notes()))
    await page.getByRole('group', { name: '一次出几张' }).getByRole('button', { name: '2 张' }).click(); await page.getByRole('button', { name: '再画 2 张' }).click(); await box.waitFor(); await until(() => data.jobs.filter((j) => j.status === 'queued').length === 2)
    be.finishSome(1); await page.waitForTimeout(2600); check('还有一张在排队，先不弹', (await notes()).length === 1, String(await notes()))
    await page.getByRole('button', { name: '取消剩下 1 张' }).click(); check('取消剩下的，画好的那张照样通知', await until(async () => (await notes()).length === 2 && /画好了/.test((await notes())[1])), String(await notes())); await page.waitForTimeout(2300); check('之后不再重复', (await notes()).length === 2, String(await notes()))
  })

scenario('离开后画完', async ({ page, check, be, data, ready }) => {
    // 关着页面时任务完成：再打开要把图补到卡片上，并存回服务器
    await page.getByRole('button', { name: '开始生成' }).click(); await until(() => data.canvases.get('friend01-c1').nodes[2].jobId); await page.goto('about:blank')
    be.go('done'); await page.goBack(); await ready()
    check('成图补到卡片上', await until(() => node(page, 'gen').getByRole('button', { name: '再画一张' }).isVisible())); check('并存回服务器', await until(() => data.canvases.get('friend01-c1').nodes[2].result?.url === data.jobs[0].url))
  })

scenario('排队取消', async ({ page, check, be, data }) => {
    await page.getByRole('button', { name: '开始生成' }).click()
    await page.getByTestId('library-template').first().click(); await page.waitForTimeout(500)
    const g2 = node(page, 'gen').nth(1)
    await g2.getByLabel('画面描述').last().fill(''); await g2.getByRole('button', { name: '开始生成' }).click(); check('空描述有提示', await page.getByText('先写一句画面描述').isVisible())
    await g2.getByLabel('画面描述').last().fill('月夜孤舟'); await g2.getByRole('button', { name: '开始生成' }).click()
    await page.getByRole('tab', { name: /我的任务/ }).click()
    check('两个任务排队', await until(async () => (await page.locator('[data-testid=job][data-status=queued]').count()) === 2))
    await page.locator('[data-testid=job][data-status=queued]').last().getByRole('button', { name: '取消排队' }).click()
    check('取消后标记', await until(async () => (await page.locator('[data-testid=job][data-status=cancelled]').count()) === 1) && data.jobs[0].status === 'cancelled')
    check('卡片恢复可生成', await g2.getByRole('button', { name: '开始生成' }).isVisible())
    // 提交失败
    be.fail['POST /_studio/jobs'] = { status: 429, message: '今天的次数用完了' }; await g2.getByRole('button', { name: '开始生成' }).click()
    check('提交失败写在卡片上', await until(() => g2.getByTestId('gen-error').getByText('没有提交成功：今天的次数用完了').isVisible())); check('没有冒出假任务', data.jobs.length === 4)
  })

scenario('模板库', async ({ page, check, shot, be }) => {
    const tiles = page.getByTestId('library-template').filter({ hasText: 'Krea-2' }); const box = (n) => node(page, 'gen').nth(n).getByLabel('画面描述'); const sent = () => be.sent('POST', '/_studio/jobs').at(-1)?.body
    check('三套官方模板', (await tiles.count()) === 3); const names = ['Krea-2: 文生图', 'Krea-2 Int8: 文生图', 'Krea-2 Int8: 图像风格参考']
    check('名称正确，鼠标停留有用途说明', (await tiles.evaluateAll((els) => els.map((e) => [e.children[1].firstChild.textContent, e.title]))).every(([n, p], i) => n === names[i] && p.length > 20))
    check('每张都有效果图', await until(() => tiles.locator('img').evaluateAll((els) => els.length === 3 && els.every((e) => e.complete && e.naturalWidth > 100)))); await shot('library')
    await tiles.nth(1).click(); await page.waitForTimeout(600); const g = node(page, 'gen').nth(1)
    check('点模板放到画布', (await g.getByTestId('flow-name').getAttribute('title')) === '模板：Krea-2 Int8: 文生图' && (await promptOf(box(1))).startsWith('Ultra low angle')); check('左上角的小图是这套模板', (await g.getByTestId('flow-name').locator('img').getAttribute('src')).includes('t2i_int8')); await shot('library-placed')
    await box(1).fill('雪地里的足球赛'); await g.getByRole('button', { name: '16:9' }).click(); await g.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1)
    check('改过的描述和比例连同模板编号一起提交', sent().templateId === 'image_krea2_turbo_t2i_int8' && sent().prompt === '雪地里的足球赛' && sent().ratio === '16:9' && sent().source === 'shared', JSON.stringify(sent()))
    await page.getByRole('tab', { name: /我的任务/ }).click(); await page.waitForTimeout(2500); check('任务里显示模板名', await page.locator('[data-testid=job][data-status=queued]').getByText(/Krea-2 Int8: 文生图/).isVisible())
    // 换模型
    await tiles.first().click(); await page.waitForTimeout(600); const g3 = node(page, 'gen').nth(2); await g3.getByRole('button', { name: '生图模型：Krea 2' }).click(); await page.getByRole('dialog', { name: '选择生图模型' }).getByRole('button', { name: '公益 image-2.6' }).click(); await g3.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 2)
    check('模型可以换；外部模型不带模板编号', sent().source === 'ch_public_image_b::image-2.6' && !('templateId' in sent()), JSON.stringify(sent()))
    check('模板放下后左上角不能换', (await g3.getByTestId('flow-name').innerText()).trim() === 'Krea-2: 文生图' && !(await g3.getByLabel(/^(画风|模板)：/).count()))
    // 风格参考：参考图卡和生图卡一起放下
    const refs = await node(page, 'ref').count(); const n = await edges(page); await tiles.nth(2).click(); await page.waitForTimeout(600); const g4 = node(page, 'gen').nth(3)
    check('风格参考带一张连好的参考图卡', (await node(page, 'ref').count()) === refs + 1 && (await edges(page)) === n + 1 && (await promptOf(box(3))).startsWith('参考 @参考图 1 的画风'), await promptOf(box(3)))
    await g4.getByRole('button', { name: '开始生成' }).click(); check('没放图时说明原因，不提交', (await page.getByText('「参考图 1」还没有放图片，先上传一张').isVisible()) && be.sent('POST', '/_studio/jobs').length === 2)
    await node(page, 'ref').nth(refs).locator('input[type=file]').setInputFiles({ name: 'style.png', mimeType: 'image/png', buffer: PNG }); await node(page, 'ref').nth(refs).getByRole('button', { name: '换图' }).waitFor(); await g4.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 3)
    check('风格参考连同参考图提交', sent().templateId === 'image_krea2_turbo_int8_image_style_reference' && sent().references.length === 1, JSON.stringify(sent()))
    const count = await node(page, 'gen').count(); await tiles.first().dragTo(page.getByTestId('stage'), { targetPosition: { x: 900, y: 120 } }); check('可以拖到画布上', (await node(page, 'gen').count()) === count + 1)
  })

scenario('参考图', async ({ page, check, shot, be, data }) => {
    const name = (n) => node(page, 'ref').nth(n).getByLabel('参考图名称')
    await node(page, 'ref').locator('input[type=file]').setInputFiles({ name: '9f8c2a7be4d14f0c.png', mimeType: 'image/png', buffer: PNG }); await until(() => be.sent('POST', '/_studio/assets').length === 1)
    check('换图不改名字', (await name(0).inputValue()) === '江南石桥'); check('上传到服务器后预览', await until(async () => (await node(page, 'ref').locator('img').getAttribute('src')).startsWith('/_studio/assets/'))); const up = be.sent('POST', '/_studio/assets')[0].body; check('上传的字段', Object.keys(up).join() === 'filename,dataUrl' && up.dataUrl.startsWith('data:image/png;base64,'), JSON.stringify(up).slice(0, 120))
    await node(page, 'ref').locator('input[type=file]').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }); check('非图片有提示', await page.getByText('这个文件不是图片').isVisible())
    await node(page, 'ref').getByRole('slider').fill('85'); check('权重滑块', await node(page, 'ref').getByText('85%').isVisible())
    const add = () => page.getByRole('toolbar', { name: '快捷工具' }).getByRole('button', { name: '参考图' }).click()
    await add(); await page.waitForTimeout(500); await add(); await page.waitForTimeout(500); check('新参考图按顺序编号', (await name(1).inputValue()) === '参考图 1' && (await name(2).inputValue()) === '参考图 2')
    await putImage(node(page, 'ref').nth(1)); check('放图也不改名', (await name(1).inputValue()) === '参考图 1')
    await name(2).fill('参考图 1'); await name(2).press('Enter'); check('重名会换一个', (await name(2).inputValue()) !== '参考图 1', await name(2).inputValue())
    await page.getByRole('toolbar', { name: '快捷工具' }).getByRole('button', { name: '整理排版' }).click(); await page.waitForTimeout(900); await shot('tidy')
    // 示例图不在服务器上，提交前要先传
    const uploads = be.sent('POST', '/_studio/assets').length; const gen = node(page, 'gen').first(); await node(page, 'ref').nth(1).locator('[data-port=out]').click(); await gen.locator('[data-port=in]').click(); const box = gen.getByLabel('画面描述'); await box.click(); await page.keyboard.press('Control+End'); await page.keyboard.type('，人物参考 @'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await gen.getByRole('button', { name: '开始生成' }).click()
    check('两张参考图都送过去，已经传过的不再传', await until(() => be.sent('POST', '/_studio/jobs').length === 1) && be.sent('POST', '/_studio/assets').length === uploads && be.sent('POST', '/_studio/jobs')[0].body.references.length === 2 && be.sent('POST', '/_studio/jobs')[0].body.references.every((r) => r.assetId), JSON.stringify(be.sent('POST', '/_studio/jobs')[0]?.body))
    check('画布内容存到服务器', await until(() => data.canvases.get('friend01-c1').nodes.length === 5)); check('不认识的字段原样保留', data.canvases.get('friend01-c1').extra === '前端不认识的字段')
    be.fail['POST /_studio/assets'] = { status: 413, message: '图片超过大小限制' }; const src = await node(page, 'ref').first().locator('img').getAttribute('src'); await node(page, 'ref').first().locator('input[type=file]').setInputFiles({ name: 'b.png', mimeType: 'image/png', buffer: PNG }); check('上传失败有原因，旧图不丢', await until(() => page.getByText('图片没有传上去：图片超过大小限制').isVisible()) && (await node(page, 'ref').first().locator('img').getAttribute('src')) === src)
  })

scenario('旧画布的文件名', async ({ page, check, data, be, ready }) => {
    await ready(); const names = await page.getByLabel('参考图名称').evaluateAll((els) => els.map((e) => e.value))
    check('文件名换成编号，看得懂的和自己改的保留', names.join() === '参考图 1,晨雾湖面,参考图 2,final-v2-20261201', names.join())
    check('描述里的引用跟着换', (await promptOf(node(page, 'gen').getByLabel('画面描述'))) === '按 @参考图 1 的构图，@参考图 2 的颜色', await promptOf(node(page, 'gen').getByLabel('画面描述')))
    await page.waitForTimeout(1200); check('只看不改时不回写', be.sent('PUT', '/_studio/canvases').length === 0 && data.canvases.size === 2)
  }, { setup: (be) => { const c = be.users.friend01.data.canvases.get('friend01-c1'); const image = c.nodes[1].image; const ref = (id, name, y, extra) => ({ id, type: 'ref', x: 0, y, name, image, weight: 60, ...extra }); Object.assign(c, { view: { x: 320, y: 80, k: 0.5 }, nodes: [ref('a', '9f8c2a7be4d14f0c8b21', 0), ref('b', '晨雾湖面', 340), ref('c', 'IMG_20261201_101112', 680), ref('d', 'final-v2-20261201', 1020, { named: true }), { ...c.nodes[2], prompt: '按 @9f8c2a7be4d14f0c8b21 的构图，@IMG_20261201_101112 的颜色' }], edges: [{ id: 'x', from: 'a', to: 'n1' }, { id: 'y', from: 'c', to: 'n1' }] }) } })

scenario('描述里的引用', async ({ page, check, shot, be, data }) => {
    const gen = node(page, 'gen'); const box = gen.getByLabel('画面描述'); const chips = box.locator('[data-ref]'); const list = page.getByRole('listbox', { name: '选择要引用的参考图' }); const text = () => promptOf(box); const key = (...ks) => ks.reduce((p, k) => p.then(() => page.keyboard.press(k)), Promise.resolve())
    check('去掉了那句说明', !/不会自动拿去画|写清要保留/.test(await page.locator('body').innerText()))
    check('引用显示成标记', (await chips.count()) === 1 && (await chips.innerText()) === '江南石桥' && (await chips.getAttribute('contenteditable')) === 'false'); await shot('chip')
    // 点标记
    await chips.click(); check('点标记选中参考图节点', await page.evaluate(() => { const at = (t) => getComputedStyle(document.querySelector(`[data-node-type=${t}]`)).zIndex; return at('ref') === '10' && at('gen') === '1' })); await page.waitForTimeout(250); await shot('chip-open')
    await key('Backspace'); check('点过再按退格，整块删掉，卡片还在', (await chips.count()) === 0 && (await text()) === '雨后的江南石板桥，配色参考 ' && (await node(page, 'ref').count()) === 1, await text())
    await key('Control+z'); check('撤销后标记回来', (await chips.count()) === 1 && (await text()).endsWith('@江南石桥')); await key('Control+Shift+z'); check('重做', (await chips.count()) === 0)
    // @ 选择
    await box.fill(''); await box.click(); await page.keyboard.type('照着@'); check('输入 @ 列出参考图', (await list.getByRole('option').count()) === 1); await shot('chip-list'); await key('Escape'); check('Esc 关闭后不再弹出', (await list.count()) === 0); await key('Backspace'); await page.keyboard.type('@'); await key('ArrowDown', 'Enter'); await page.keyboard.type('画一座桥')
    check('选中后变成标记，接着能写字', (await text()) === '照着@江南石桥 画一座桥' && (await chips.count()) === 1, await text())
    await until(() => data.canvases.get('friend01-c1').nodes[2].prompt === '照着@江南石桥 画一座桥'); check('存的是普通文字', data.canvases.get('friend01-c1').nodes[2].prompt === '照着@江南石桥 画一座桥')
    await key('Home', 'ArrowRight', 'ArrowRight', 'Delete'); check('往后删也是整块', (await text()) === '照着 画一座桥', await text()); await key('Control+z')
    // 光标跨过标记只要一步
    await key('Home', 'ArrowRight', 'ArrowRight', 'ArrowRight'); await page.keyboard.type('的'); check('光标不会停在标记里面', (await text()) === '照着@江南石桥的 画一座桥', await text())
    // 中文输入法：组字过程中不打断，回车只上屏
    const ime = await page.context().newCDPSession(page); const compose = async (...steps) => { for (const t of steps) await ime.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length }) }
    await key('End'); await compose('q', 'qiao', '桥'); await ime.send('Input.insertText', { text: '桥' }); check('输入法上屏一次', (await text()) === '照着@江南石桥的 画一座桥桥', await text()); await key('Backspace')
    await page.keyboard.type('@'); await compose('s', 'shi'); await ime.send('Input.insertText', { text: '石桥' }); check('用中文也能筛选参考图', (await list.getByRole('option').count()) === 1); await key('Enter'); check('筛选后选中', (await chips.count()) === 2, await text()); await key('Backspace', 'Backspace'); check('删掉第二块', (await chips.count()) === 1 && (await text()) === '照着@江南石桥的 画一座桥', await text())
    // 换行、粘贴、剪切
    await key('End', 'Enter'); await page.keyboard.type('第二行'); check('回车换行', (await text()).endsWith('桥\n第二行'), JSON.stringify(await text()))
    await key('Control+a', 'Control+x'); check('剪切后清空，出现提示语', (await text()) === '' && (await gen.getByText('写要画什么。用到参考图时').isVisible())); await key('Control+v'); check('粘贴回来还是标记', (await chips.count()) === 1 && (await text()) === '照着@江南石桥的 画一座桥\n第二行', JSON.stringify(await text()))
    // 改名
    const name = page.getByLabel('参考图名称'); await name.fill('老石桥'); await name.press('Enter'); check('改名后标记跟着变', (await chips.innerText()) === '老石桥' && (await text()).startsWith('照着@老石桥的'), await text())
    await page.waitForTimeout(1200); await page.reload(); await node(page, 'ref').waitFor(); check('改过的名字刷新后保留', (await name.inputValue()) === '老石桥' && (await chips.innerText()) === '老石桥')
    // 名字互为前缀
    await name.fill('参考图 10'); await name.press('Enter'); await page.getByRole('toolbar', { name: '快捷工具' }).getByRole('button', { name: '参考图' }).click(); await page.waitForTimeout(500); const second = page.getByLabel('参考图名称').nth(1); await second.fill('参考图 1'); await second.press('Enter')
    check('参考图 10 不会认成参考图 1', (await chips.innerText()) === '参考图 10', await chips.innerText())
    await gen.getByLabel(/^断开参考图/).click(); check('断开后标记变灰', await chips.evaluate((e) => e.classList.contains('ref-chip-off'))); await gen.getByRole('button', { name: '开始生成' }).click(); check('引用了没连上的图时说明原因', (await page.getByText('「参考图 10」还没有连到这张生图卡').isVisible()) && be.sent('POST', '/_studio/jobs').length === 0)
  })

scenario('助手', async ({ page, check, shot, be }) => {
    await node(page, 'gen').getByRole('button', { name: 'AI 润色' }).click(); await page.getByText('已润色').waitFor()
    const box = node(page, 'gen').getByRole('textbox', { name: '画面描述' }); const chats = () => be.sent('POST', '/_studio/chat').map((r) => r.body)
    const asked = be.sent('POST', '/_studio/polish')[0].body; check('润色请求与结果', asked.text === '雨后的江南石板桥，配色参考 〔图1〕' && asked.styleName === '自然人像' && asked.modelKey === 'ch_public_chat::deepseek-v4.1-flash' && (await promptOf(box)) === '雨后的江南石板桥，配色参考 @江南石桥，柔光，自然人像', JSON.stringify([asked, await promptOf(box)]))
    await page.getByRole('button', { name: '撤回润色' }).last().click(); check('撤销润色', (await promptOf(box)) === '雨后的江南石板桥，配色参考 @江南石桥', await promptOf(box))
    await page.getByRole('button', { name: '帮我润色提示词' }).click(); await page.getByTestId('suggestion').nth(1).waitFor()
    check('快捷指令带上选中卡的描述', chats()[0].references[0].nodeId === 'n1' && chats()[0].references[0].text.includes('雨后的江南石板桥'), JSON.stringify(chats()[0]))
    check('请求字段符合契约', Object.keys(chats()[0]).sort().join() === 'images,modelKey,reasoningEffort,references,sessionId,text', Object.keys(chats()[0]).join())
    const text = await page.getByTestId('suggestion').nth(1).locator('p').innerText(); await page.getByTestId('suggestion').nth(1).getByRole('button', { name: '一键填入选中生图卡' }).click()
    check('建议填入选中卡', (await promptOf(box)) === text, `${await promptOf(box)} / ${text}`); await page.waitForTimeout(300); await shot('chat')
    await page.getByRole('button', { name: '扩写四格分镜' }).click(); await page.getByRole('button', { name: '一次铺成四张分镜卡' }).click(); await page.waitForTimeout(600); check('铺成四张', (await node(page, 'text').count()) === 5)
    const input = page.getByLabel('对 AI 助手说'); await input.fill('只回一段话'); await page.keyboard.press('Enter'); await page.getByText('收到：只回一段话').waitFor()
    await page.getByTestId('messages').getByRole('button', { name: '一键填入选中生图卡' }).last().click(); check('没有建议时整段也能填入', (await promptOf(box.first())) === '收到：只回一段话')
    // 贴图
    await page.getByTestId('composer').locator('input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG }); await page.getByAltText('待发送图片').waitFor(); await input.fill('看看这张'); await input.press('Enter'); await page.getByText('收到：看看这张').waitFor()
    check('粘贴的图片一起发出', chats().at(-1).images[0] === `data:image/png;base64,${PNG.toString('base64')}`)
    // 失败与重试
    be.fail['POST /_studio/chat'] = { status: 502, message: '模型暂时不可用' }; await input.fill('再来一次'); await input.press('Enter'); check('对话失败显示原因', await until(() => page.getByRole('alert').getByText('没有收到回复：模型暂时不可用').isVisible())); await page.waitForTimeout(200); await shot('chat-failed')
    be.fail = {}; await page.getByRole('button', { name: '再试一次' }).click(); check('可以重试', await until(() => page.getByText('收到：再来一次').isVisible()) && (await page.getByText('模型暂时不可用').count()) === 0)
    be.fail['POST /_studio/polish'] = { status: 500, message: '润色服务出错' }; const before = await promptOf(box.first()); await node(page, 'gen').getByRole('button', { name: 'AI 润色' }).click(); check('润色失败不改原文', await until(() => page.getByText('没有润色成功：润色服务出错').isVisible()) && (await promptOf(box.first())) === before)
  })

scenario('朋友权限与主题', async ({ page, check, be, ready }) => {
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme)
    check('朋友看不到高级按钮', (await page.getByRole('button', { name: '高级节点编辑器' }).count()) === 0); check('默认浅色', (await theme()) === 'light')
    check('朋友界面无后台/计费字样', !/后台|计费|充值|余额|套餐|系统渠道|演示|视角/.test(await page.locator('body').innerText()))
    await page.getByLabel('切换到深色').click(); check('按用户 ID 记住主题', (await page.evaluate(() => localStorage.getItem('canvas_theme:friend01'))) === 'dark'); await page.waitForTimeout(400)
    await page.reload(); await ready(); check('刷新仍是深色', (await theme()) === 'dark')
    check('没有请求管理员接口', be.sent('POST', '/_studio/admin').length === 0)
  })

scenario('管理员', async ({ page, check, shot, be, ctx }) => {
    const adv = page.getByRole('button', { name: '高级节点编辑器' }); check('管理员有高级按钮', (await adv.count()) === 1)
    const view = page.getByTestId('editor'); const cover = page.getByTestId('editor-cover'); const phase = () => view.getAttribute('data-phase'); const back = page.getByRole('button', { name: '返回画布' }); const url = page.url()
    be.editorDelay = 1200; await adv.click(); check('先出现过渡画面', await until(async () => (await phase()) === 'loading' && (await cover.getByText('正在打开节点编辑器').isVisible()))); await page.waitForTimeout(450); await shot('editor-loading')
    check('没有开新窗口，也没有离开页面', ctx.pages().length === 1 && page.url() === url); check('载入完才撤掉过渡画面', (await phase()) === 'loading' && (await until(async () => (await phase()) === 'ready')))
    const inside = page.frameLocator('iframe[title="高级节点编辑器"]'); await page.waitForTimeout(600); check('编辑器在当前页面里', (await inside.getByText('假的节点编辑器').isVisible()) && !(await cover.isVisible())); await inside.getByLabel('编辑器里的字').fill('没保存的内容'); await shot('editor')
    check('用表单 POST 提交跳转码', be.handoffs.length === 1 && be.handoffs[0].method === 'POST' && be.handoffs[0].body === 'code=one-time-code', JSON.stringify(be.handoffs)); check('跳转码不在网址里', page.frames().every((f) => !f.url().includes('one-time-code')) && !be.handoffs[0].url.includes('one-time-code'))
    const cards = await page.locator('[data-node-id]').count(); await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Delete'); check('编辑器开着时按键动不到画布', (await page.locator('[data-node-id]').count()) === cards)
    await back.click(); check('能返回画布', await until(async () => !(await view.isVisible()) && (await page.getByRole('button', { name: '开始生成' }).isVisible()))); await node(page, 'text').getByLabel('文本内容').fill('回来还能写')
    await adv.click(); await page.waitForTimeout(450); check('再切过去还是原样，不重新载入', (await inside.getByLabel('编辑器里的字').inputValue()) === '没保存的内容' && be.handoffs.length === 1)
    be.fail['POST /_studio/admin'] = { status: 503, message: '节点编辑器没有启动' }; await page.getByRole('button', { name: '重新打开编辑器' }).click(); check('失败时说明原因', await until(() => cover.getByText('节点编辑器没有启动').isVisible())); await page.waitForTimeout(550); await shot('editor-failed')
    be.fail = {}; await cover.getByRole('button', { name: '再试一次' }).click(); check('可以重试', await until(async () => (await phase()) === 'ready') && be.handoffs.length === 2); await back.click(); await page.waitForTimeout(400)
    await page.getByLabel('切换到深色').click(); await page.waitForTimeout(600); await shot('dark')
  }, { user: 'admin' })

scenario('外部生图', async ({ page, check, shot, be }) => {
    await node(page, 'gen').getByRole('button', { name: '生图模型：Krea 2' }).click()
    const menu = page.getByRole('dialog', { name: '选择生图模型' }); const groups = (await menu.getByRole('group').allInnerTexts()).join('|').replace(/\s*\n\s*/g, ',')
    check('生图菜单只列已勾选的模型', groups === '共享显卡,Krea 2,Qwen Image 2.1,FLUX.2 Klein,Z-Image Turbo,MOSS,Anima 动漫,Anything V5|公益模型,公益 gpt-image-2.6-flare,公益 image-2.6', groups); await shot('image-models')
    await menu.getByRole('button', { name: '公益 image-2.6' }).click(); be.go('running'); await page.getByRole('button', { name: '开始生成' }).click(); await page.locator('[data-testid=job-progress][data-status=running]').waitFor()
    check('来源写明渠道和模型', be.sent('POST', '/_studio/jobs')[0].body.source === 'ch_public_image_b::image-2.6'); check('外部通道不占显卡', (await page.getByTestId('gpu-pill').getAttribute('data-state')) === 'sleeping'); be.go('done')
    await page.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 15000 }); check('外部通道出图', true)
  })

scenario('模型与参数', async ({ page, check, shot, be, data }) => {
    const g = node(page, 'gen'); const button = (name) => g.getByRole('button', { name: `生图模型：${name}` }); const menu = page.getByRole('dialog', { name: '选择生图模型' }); const params = g.getByRole('group', { name: '模型参数' }); const sent = () => be.sent('POST', '/_studio/jobs').at(-1)?.body
    const hidden = async () => !/Xiaok|MLGB7|免费共享|L4/.test(await page.evaluate(() => document.body.innerText + [...document.querySelectorAll('[title],[aria-label]')].map((e) => `${e.title} ${e.getAttribute('aria-label')}`).join()))
    const pick = async (from, to) => { await button(from).click(); await menu.getByRole('button', { name: to, exact: true }).click() }
    const draw = async () => { const n = be.sent('POST', '/_studio/jobs').length; await g.getByRole('button', { name: /开始生成|再画一张/ }).click(); await until(() => be.sent('POST', '/_studio/jobs').length > n); be.go('done'); await g.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 }) }
    const old = await promptOf(g.getByLabel('画面描述'))
    check('卡片直接写模型名', await button('Krea 2').isVisible()); check('共享模型没有参数可调', (await params.count()) === 0)
    await pick('Krea 2', 'Anything V5'); check('换共享模型后卡片显示它', await button('Anything V5').isVisible()); check('画风跟着换成用它的，描述不变', (await g.getByLabel('画风：动漫头像').isVisible()) && (await promptOf(g.getByLabel('画面描述'))) === old)
    await page.getByRole('button', { name: '撤销' }).last().click(); check('可以撤销', (await button('Krea 2').isVisible()) && (await g.getByLabel('画风：自然人像').isVisible()))
    await pick('Krea 2', 'MOSS'); await draw(); check('提交的就是显示的模型', sent().source === 'shared' && sent().styleId === 'moss' && !('params' in sent()), JSON.stringify(sent()))
    await g.getByLabel('画风：MOSS 通用预设').click(); await page.getByRole('dialog', { name: '选择画风' }).getByText('动漫风景').click(); check('换画风时模型名跟着变', await button('Anything V5').isVisible())
    // 公益模型
    await button('Anything V5').click(); check('同名公益模型只出现一次', (await menu.getByRole('button', { name: '公益 gpt-image-2.6-flare' }).count()) === 1); check('菜单里没有渠道名', await hidden()); await menu.getByRole('button', { name: '公益 gpt-image-2.6-flare' }).click()
    const quality = params.getByLabel('画质'); const options = () => quality.locator('option').allInnerTexts()
    check('只列几个接口都支持的参数和取值', (await params.locator('label').count()) === 1 && (await options()).join() === '自动,高', (await params.innerText()) + (await options()).join())
    await quality.selectOption({ label: '高' }); await page.waitForTimeout(300); await shot('image-params'); await draw(); check('参数随请求提交', sent().source === 'ch_public_image_a::gpt-image-2.6-flare' && JSON.stringify(sent().params) === '{"quality":"high"}', JSON.stringify(sent()))
    await pick('公益 gpt-image-2.6-flare', '公益 image-2.6'); const seed = params.getByLabel('随机种子'); check('服务器没给名称和默认值也能用', (await options()).join() === '默认,低,高,标准' && (await quality.inputValue()) === '1')
    await quality.selectOption({ label: '默认' }); await seed.fill('500'); await seed.blur(); check('数字收进允许范围', (await seed.inputValue()) === '100'); await draw(); check('没选的不提交', JSON.stringify(sent().params) === '{"seed":100}', JSON.stringify(sent()))
    await until(() => data.canvases.get('friend01-c1').nodes.at(-1).params?.seed === 100); await page.reload(); await node(page, 'gen').waitFor(); check('刷新后参数还在', (await seed.inputValue()) === '100')
    await pick('公益 image-2.6', 'Krea 2'); check('切回共享模型后参数收起', (await params.count()) === 0)
    // 设置页：同名接口合成一行，其中一个停用后仍能用另一个
    await page.getByRole('tab', { name: '设置' }).click(); await page.getByRole('button', { name: '生图API' }).click(); const row = page.getByTestId('channel').getByText('公益 gpt-image-2.6-flare', { exact: true })
    check('设置页同名只有一行，不写渠道，成员不能勾选', (await row.count()) === 1 && (await hidden()) && (await page.getByTestId('channel').getByRole('checkbox').count()) === 0)
    data.channels[1].models.find((m) => m.id === 'gpt-image-2.6-flare').enabled = true; data.channels[2].models.find((m) => m.id === 'gpt-image-2.6-flare').enabled = false; await page.reload(); await node(page, 'gen').waitFor()
    await pick('Krea 2', '公益 gpt-image-2.6-flare'); check('只剩一个接口时用它自己的参数', (await options()).join() === '自动,低,高' && (await params.getByLabel('步数').getAttribute('placeholder')) === '20')
  })

scenario('选择器', async ({ page, check, shot }) => {
    const empty = await page.getByTestId('chat-empty').boundingBox(); const list = await page.getByTestId('messages').boundingBox()
    check('空对话只有一句引导', (await page.getByTestId('chat-empty').innerText()).trim() === '说说你想画什么')
    check('空对话提示上下居中', Math.abs(empty.y + empty.height / 2 - (list.y + list.height / 2)) < 2)
    const model = page.getByRole('button', { name: /^对话模型：/ }); const effort = page.getByRole('button', { name: /^思考强度：/ })
    const m = await model.boundingBox(); const e = await effort.boundingBox(); const c = await page.getByTestId('composer').boundingBox()
    check('两个选择器与对话框同宽', Math.abs(m.x - c.x) < 0.6 && Math.abs(e.x + e.width - c.x - c.width) < 0.6 && m.y === e.y && m.height === e.height, JSON.stringify({ m, e, c }))
    const style = (l) => l.evaluate((el) => { const s = getComputedStyle(el); return [s.borderColor, s.borderRadius, s.backgroundColor, s.fontSize].join() })
    check('两个选择器样式一致', (await style(model)) === (await style(effort)))
    check('模型名完整显示', await model.locator('span[title^="公益"]').evaluate((el) => el.scrollWidth <= el.clientWidth), await model.innerText())
    await model.click()
    const menu = page.getByRole('dialog', { name: '对话模型' }); const box = await menu.boundingBox()
    check('模型菜单向上展开', box.y + box.height <= m.y, JSON.stringify(box))
    check('只有供应商和模型名', (await menu.innerText()).split('\n').map((x) => x.trim()).filter(Boolean).join('|') === '公益模型|公益 deepseek-v4.1-flash', await menu.innerText())
    const cap = (k) => menu.locator(`[data-cap=${k}]`)
    check('扳手正常、眼睛红色带斜杠', (await cap('supportsTools').getAttribute('data-on')) === 'true' && (await cap('supportsImageInput').getAttribute('data-on')) === 'false' && (await cap('supportsImageInput').locator('path[d="M3 3 21 21"]').count()) === 1 && (await cap('supportsTools').locator('path[d="M3 3 21 21"]').count()) === 0)
    await page.waitForTimeout(250); await shot('picker-model')
    await page.keyboard.press('Escape'); await effort.click()
    const eb = await page.getByRole('dialog', { name: '思考强度' }).boundingBox()
    check('思考强度菜单向上展开', eb.y + eb.height <= e.y); await page.waitForTimeout(250); await shot('picker-effort')
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
    check('键盘可选思考强度', (await effort.innerText()).trim() === '思考 · 高', await effort.innerText())
    check('选长短不同的值宽度不变', (await effort.boundingBox()).width === e.width)
  })

scenario('接口设置', async ({ page, check, shot, be, data, ready }) => {
    await page.getByRole('tab', { name: '设置' }).click()
    const chatBtn = page.getByRole('button', { name: '对话API' }); const imageBtn = page.getByRole('button', { name: '生图API' }); const groups = page.getByTestId('channel'); const KEY = 'sk-e2e-fake'
    check('默认在对话API', (await chatBtn.getAttribute('aria-pressed')) === 'true' && (await groups.allInnerTexts()).join().replace(/\s*\n\s*/g, ',') === '公益模型,公益 deepseek-v4.1-flash', (await groups.allInnerTexts()).join())
    check('顶部三个并列选项', (await page.getByRole('group', { name: '设置分类' }).getByRole('button').allInnerTexts()).join() === '对话API,生图API,提示词模板')
    await page.waitForTimeout(200); await shot('settings-chat'); await imageBtn.click(); check('切到生图API', (await groups.count()) === 1); check('公益分组只列模型名，没有密钥和勾选框', (await page.getByLabel('API Key').count()) === 0 && (await groups.getByRole('checkbox').count()) === 0 && (await groups.first().innerText()).includes('公益 image-2.6')); await shot('settings-image')

    await chatBtn.click(); await page.getByRole('button', { name: '添加我的接口' }).click()
    const form = page.getByRole('region', { name: '新接口' }); const url = page.getByLabel('接口地址'); const rows = form.locator('li'); const status = form.getByRole('status'); const fetchBtn = page.getByRole('button', { name: '获取模型' }); const save = page.getByRole('button', { name: '保存接口' })
    await url.fill('https://alpha.example.com/v1'); await fetchBtn.click(); check('没填密钥有提示', /API Key/.test(await status.innerText()))
    await page.getByLabel('API Key').fill(KEY); await page.getByRole('button', { name: '测试连通性' }).click(); await page.getByText('连通正常，发现 3 个模型').waitFor()
    const sent = be.sent('POST', '/_studio/channels/test')[0].body; check('测试请求体', JSON.stringify(sent) === JSON.stringify({ baseUrl: 'https://alpha.example.com/v1', protocol: 'openai-responses', apiKey: KEY }), JSON.stringify(sent))
    await fetchBtn.click(); await page.getByText('获取到 2 个模型').waitFor(); check('只列出对话模型', (await rows.allInnerTexts()).map((x) => x.trim()).join() === 'alpha-chat,alpha-mini')
    await rows.first().getByRole('checkbox').check(); await page.getByLabel('手动填写模型').fill('my-manual'); await page.keyboard.press('Enter'); check('手动填写模型', (await rows.count()) === 3); await page.waitForTimeout(200); await shot('settings-form')
    await fetchBtn.click(); await page.getByText('获取到 2 个模型').waitFor(); check('再次获取整表替换', (await rows.count()) === 2)
    await url.press('End'); await page.keyboard.type('x'); check('改地址后模型立刻清空', (await rows.count()) === 0 && (await status.count()) === 0)
    for (const [host, text] of [['missing', '接口不存在'], ['denied', '接口返回 HTTP 401'], ['html', '不是接口数据']]) { await url.fill(`https://${host}.example.com/v1`); await fetchBtn.click(); await page.getByText(text).waitFor(); check(`失败显示原因：${text}`, (await rows.count()) === 0) }
    await url.fill('https://refused.example.com/v1'); await form.getByRole('button', { name: '测试连通性' }).click(); await status.getByText('API Key 不对').waitFor(); check('测试没连上时是红字，不打对勾', (await status.getAttribute('class')).includes('text-danger'))
    await shot('settings-error')
    await url.fill('https://slow.example.com/v1'); await fetchBtn.click(); await page.waitForTimeout(150); await url.fill('https://beta.example.com/v1'); await page.waitForTimeout(1100); check('改地址后，迟到的结果被丢弃', (await rows.count()) === 0 && (await status.count()) === 0)
    await fetchBtn.click(); check('只有一个模型时自动勾上', await until(() => rows.first().getByRole('checkbox').isChecked()))
    const wrench = form.getByRole('button', { name: 'beta-chat：工具调用' }); const cold = await wrench.getAttribute('data-on'); await form.getByRole('button', { name: '测试连通性' }).click(); await page.getByText('正在让 beta-chat 试着调用工具').waitFor(); await status.getByText('会调用工具，走 Responses 接口').waitFor(); check('真试过才说会用工具', cold === 'false' && (await wrench.getAttribute('data-on')) === 'true' && be.sent('POST', '/_studio/channels/test').at(-1).body.model === 'beta-chat')
    be.fail['POST /_studio/channels'] = { status: 500, message: '写不进去' }; await save.click(); check('保存失败留着表单', await until(() => page.getByText('没有保存成功：写不进去').isVisible()) && (await url.inputValue()).includes('beta')); be.fail = {}
    await save.click(); check('保存后按供应商分组', await until(async () => (await groups.count()) === 2) && (await groups.last().innerText()).replace(/\s*\n\s*/g, ',') === '我的接口,beta-chat'); const mine = data.channels.at(-1); check('密钥交给服务器', data.keys.get(mine.id) === KEY)
    check('密钥不留在页面和存储里', !(await page.evaluate(() => JSON.stringify({ ...localStorage }) + document.documentElement.outerHTML)).includes(KEY))

    await page.getByLabel('编辑 我的接口').click(); const key = page.getByLabel('API Key'); check('只显示已配置，不回显', (await key.inputValue()) === '' && (await key.getAttribute('placeholder')).startsWith('已配置')); await shot('settings-saved')
    await fetchBtn.click(); await page.getByText('获取到 1 个模型').waitFor(); const again = be.sent('POST', '/_studio/channels/fetch-models').at(-1).body; check('不重填密钥时带接口编号、不带空密钥', again.channelId === mine.id && !('apiKey' in again), JSON.stringify(again))
    await page.getByLabel('接口名称').fill('改过的名字'); await save.click(); check('改名后密钥没被清空', await until(() => data.channels.at(-1).name === '改过的名字') && data.keys.get(mine.id) === KEY && data.channels.at(-1).hasApiKey)
    await page.getByRole('tab', { name: 'AI 助手' }).click(); await page.getByRole('button', { name: /^对话模型：/ }).click(); await page.waitForTimeout(200); await shot('picker-groups'); await page.getByRole('dialog', { name: '对话模型' }).getByRole('button', { name: /beta-chat/ }).click()
    await page.reload(); await ready(); check('刷新后仍是所选模型', await page.getByRole('button', { name: '对话模型：beta-chat' }).isVisible())
    await page.getByRole('tab', { name: '设置' }).click(); await page.getByLabel('删除 改过的名字').click(); await page.getByRole('dialog').getByRole('button', { name: '删除接口' }).click(); check('删除接口', await until(() => data.channels.length === 3) && await until(async () => (await groups.count()) === 1))
    await page.getByRole('tab', { name: 'AI 助手' }).click(); check('选择器退回可用模型', await page.getByRole('button', { name: '对话模型：公益 deepseek-v4.1-flash' }).isVisible())
  })

scenario('公益接口管理', async ({ page, check, shot, be, data }) => {
    await page.getByRole('tab', { name: '设置' }).click(); await page.getByRole('button', { name: '生图API' }).click()
    const area = page.getByRole('region', { name: '公益接口', exact: true }); const groups = area.getByTestId('channel'); const KEY = 'sk-public-fake'
    check('管理员看得到每个公益接口', await until(async () => (await groups.count()) === 2) && await area.getByLabel('编辑 Xiaok').isVisible() && await area.getByLabel('删除 MLGB7').isVisible()); check('和自己的接口分开', await page.getByRole('region', { name: '我自己的接口' }).getByRole('button', { name: '添加我的接口' }).isVisible()); await shot('public-list')
    await area.getByRole('checkbox', { name: '公益 gpt-image-2.5', exact: true }).check(); check('勾选存到服务器，不把空密钥发回去', await until(() => data.channels[1].models[0].enabled) && !('apiKey' in be.sent('PUT', '/_studio/channels')[0].body))
    const models = async () => { await page.getByRole('button', { name: /^选择模型|^生图模型/ }).first().click(); const t = await page.getByRole('dialog').last().innerText(); await page.keyboard.press('Escape'); return t }
    check('勾上后画布上就能选', await until(async () => (await models()).includes('公益 gpt-image-2.5')), await models())
    await area.getByRole('checkbox', { name: '公益 gpt-image-2.5', exact: true }).uncheck(); check('取消后画布上就没有了', await until(async () => !(await models()).includes('公益 gpt-image-2.5')))
    be.fail['PUT /_studio/channels'] = { status: 403, message: '不能改公共接口' }; await area.getByRole('checkbox', { name: '公益 image-2.6' }).click(); check('没存上时换回原样并说明', await until(() => page.getByText('勾选没有保存：不能改公共接口').isVisible()) && await until(() => area.getByRole('checkbox', { name: '公益 image-2.6' }).isChecked())); be.fail = {}
    // 添加
    await area.getByRole('button', { name: '添加公益接口' }).click(); const form = area.getByRole('region', { name: '新接口' }); await form.getByLabel('接口名称').fill('新的公益源'); await form.getByLabel('接口地址').fill('https://alpha.example.com/v1'); await form.getByLabel('API Key').fill(KEY); await form.getByRole('button', { name: '获取模型' }).click(); await form.getByRole('checkbox', { name: 'alpha-draw' }).check(); await shot('public-form'); await form.getByRole('button', { name: '保存接口' }).click()
    check('存成公益接口', await until(() => data.channels.at(-1).name === '新的公益源') && data.channels.at(-1).scope === 'public' && data.keys.get(data.channels.at(-1).id) === KEY && await until(async () => (await groups.count()) === 3)); check('存好就能选', await until(async () => (await models()).includes('alpha-draw'))); check('密钥不留在页面里', !(await page.evaluate(() => JSON.stringify({ ...localStorage }) + document.documentElement.outerHTML)).includes(KEY))
    // 改地址要重填密钥才能测
    await area.getByLabel('编辑 新的公益源').click(); const edit = groups.last(); await edit.getByLabel('接口地址').fill('https://beta.example.com/v1'); const probes = be.sent('POST', '/_studio/channels/test').length; await edit.getByRole('button', { name: '测试连通性' }).click(); check('换了地址没填密钥时不拿旧地址充数', await edit.getByText('请重新填写 API Key').isVisible() && be.sent('POST', '/_studio/channels/test').length === probes); const puts = be.sent('PUT', '/_studio/channels').length; await edit.getByRole('button', { name: '保存接口' }).click(); await page.waitForTimeout(300); check('也不能带着旧密钥存到新地址', await edit.getByText('请重新填写 API Key').isVisible() && be.sent('PUT', '/_studio/channels').length === puts); await edit.getByRole('button', { name: '取消' }).click()
    // 勾选还在路上就改名：两样都要留下
    be.slow['PUT /_studio/channels'] = 900; await area.getByRole('checkbox', { name: 'alpha-draw', exact: true }).uncheck(); await page.waitForTimeout(100); await area.getByLabel('编辑 新的公益源').click(); await groups.last().getByLabel('接口名称').fill('改过名的源'); await groups.last().getByRole('button', { name: '保存接口' }).click(); await page.waitForTimeout(100); be.slow = {}; await area.getByLabel('编辑 改过名的源').waitFor(); await page.waitForTimeout(1100); const last = data.channels.at(-1); check('勾选和改名同时保存，互不覆盖', last.name === '改过名的源' && last.models.find((m) => m.id === 'alpha-draw')?.enabled === false && await area.getByLabel('编辑 改过名的源').isVisible(), JSON.stringify(last))
    await area.getByRole('checkbox', { name: 'alpha-draw', exact: true }).check(); await until(async () => (await models()).includes('alpha-draw')); await area.getByLabel('编辑 改过名的源').click(); await groups.last().getByLabel('接口名称').fill('新的公益源'); await groups.last().getByRole('button', { name: '保存接口' }).click(); await area.getByLabel('编辑 新的公益源').waitFor()
    await area.getByLabel('删除 新的公益源').click(); check('删除前说明影响所有人', await page.getByRole('dialog').getByText('所有人都会用不了').isVisible()); await page.getByRole('dialog').getByRole('button', { name: '删除接口' }).click(); check('删掉后不能再选', await until(async () => (await groups.count()) === 2) && await until(async () => !(await models()).includes('alpha-draw')))
    await page.getByRole('button', { name: '对话API' }).click(); check('对话接口也能管', await area.getByLabel('编辑 Xiaok 对话').isVisible() && await area.getByRole('button', { name: '添加公益接口' }).isVisible())
  }, { user: 'admin' })

scenario('润色模型', async ({ page, check, shot, be, data, ready }) => {
    const chat = data.channels.find((c) => c.protocol !== 'openai-images'); chat.models.push({ id: 'second-chat', label: '第二个对话模型', kind: 'chat', enabled: true, supportsTools: false, supportsImageInput: false }); await page.reload(); await ready()
    const g = node(page, 'gen').first(); const pick = g.getByRole('button', { name: /^润色模型：/ }); const run = async () => { const n = be.sent('POST', '/_studio/polish').length; await g.getByRole('button', { name: 'AI 润色' }).click(); await until(() => be.sent('POST', '/_studio/polish').length > n); await g.getByRole('button', { name: 'AI 润色' }).waitFor(); return be.sent('POST', '/_studio/polish').at(-1).body.modelKey }
    const first = await run(); check('默认跟随 AI 助手', !first.endsWith('second-chat') && (await pick.getAttribute('aria-label')) === '润色模型：跟随 AI 助手', first)
    await pick.click(); await page.waitForTimeout(200); await shot('polish-model'); await page.getByRole('dialog', { name: '选择润色模型' }).getByRole('button', { name: '第二个对话模型' }).click(); check('润色用自己选的', (await run()).endsWith('::second-chat')); check('不影响 AI 助手用的模型', !(await page.getByRole('button', { name: '对话模型：第二个对话模型' }).count()))
    await page.reload(); await ready(); check('刷新后还记得', (await pick.getAttribute('aria-label')) === '润色模型：第二个对话模型')
    await pick.click(); await page.getByRole('dialog', { name: '选择润色模型' }).getByRole('button', { name: /^跟随 AI 助手/ }).click(); check('能改回跟随', (await run()) === first)
  })

scenario('提示排队', async ({ page, check, shot }) => {
    const list = page.getByTestId('toasts'); const rows = list.locator(':scope > div'); const bar = page.getByRole('toolbar', { name: '快捷工具' }); const head = await page.locator('main').boundingBox()
    await page.getByRole('button', { name: '角色设定与分镜', exact: true }).first().click(); await page.getByRole('button', { name: '新建空白画布' }).click(); await list.locator(':scope > div').first().waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
    for (let i = 0; i < 2; i++) { await bar.getByRole('button', { name: '整理排版' }).click(); await page.waitForTimeout(60) }
    check('同一句话不重复排', (await rows.count()) === 1, String(await rows.count())); const first = await rows.first().boundingBox(); check('贴着顶栏', first.y - head.y > 4 && first.y - head.y < 20, JSON.stringify({ first, head }))
    await placeFlow(page, '自然人像'); await placeFlow(page, '中文海报'); await placeFlow(page, '电影风景'); await page.waitForTimeout(250); const all = await rows.evaluateAll((els) => els.map((e) => ({ text: e.innerText, y: e.getBoundingClientRect().top, b: e.getBoundingClientRect().bottom }))); await shot('toast-queue')
    const flows = all.filter((t) => t.text.includes('已放好')); check('从上往下按先后排，不重叠', flows.length === 3 && ['自然人像', '中文海报', '电影风景'].every((n, i) => flows[i].text.includes(n)) && all.every((t, i) => !i || t.y >= all[i - 1].b), JSON.stringify(all))
    await rows.filter({ hasText: '自然人像' }).getByRole('button', { name: '撤销' }).click(); await page.waitForTimeout(350); check('走掉一条，下面的补上来', await until(async () => (await rows.first().boundingBox()).y === first.y && (await rows.first().innerText()).includes('中文海报'))); check('撤销的是对应的那一条', (await node(page, 'gen').count()) === 2)
    check('到时间都会走', await until(async () => (await rows.count()) === 0, 9000))
  })

scenario('文字工作流接参考图', async ({ page, check, shot, be }) => {
    await newCanvas(page); await placeFlow(page, '动漫头像'); check('动漫头像自带参考图卡', (await node(page, 'ref').count()) === 1 && (await promptOf(node(page, 'gen').getByLabel('画面描述'))).startsWith('@参考图'))
    await putImage(node(page, 'ref').first()); await node(page, 'gen').getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1); const a = be.sent('POST', '/_studio/jobs')[0]?.body; check('带着图提交，出方图', a?.mode === 'edit' && a.references.length === 1 && a.outRatio === '1:1' && a.styleId === 'qwen', JSON.stringify(a)); be.go('done')
    await newCanvas(page, '空白画布 1'); await placeFlow(page, '自然人像'); const g = node(page, 'gen').first(); const box = g.getByLabel('画面描述'); const old = await promptOf(box); check('文字工作流先不带图', (await node(page, 'ref').count()) === 0)
    await g.getByRole('button', { name: '加参考图' }).click(); check('点一下就在左边接好', await until(async () => (await node(page, 'ref').count()) === 1 && (await edges(page)) === 1) && await page.getByText('已换成 Qwen Image 2.1 照着参考图画').isVisible()); await settle(page); await shot('ref-added')
    const lead = await promptOf(box); check('描述补上参考图，原来的话留着', lead.includes('@参考图') && lead.endsWith(old), lead); check('名字不变，模型换了', await g.getByTestId('flow-name').innerText() === '自然人像' && await g.getByText('Qwen Image 2.1').isVisible())
    await g.getByRole('button', { name: '开始生成' }).click(); check('没放图时说清楚，还能改回去', await page.getByText('还没有放图片，先上传一张').isVisible() && await page.getByRole('button', { name: '改回只按文字画' }).last().isVisible())
    const n = be.sent('POST', '/_studio/jobs').length; await putImage(node(page, 'ref').first()); await g.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length > n); const b = be.sent('POST', '/_studio/jobs').at(-1).body; check('参考图真的送去', b.mode === 'edit' && b.references.length === 1 && b.prompt.includes('主角'), JSON.stringify(b)); be.go('done'); await g.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 15000 })
    await g.getByLabel(/^断开参考图/).click(); check('断开后回到原来的模型和描述', await until(async () => (await promptOf(box)) === old) && await g.getByText('Krea 2').isVisible()); await page.getByRole('button', { name: '撤销' }).last().click(); check('撤销断开，参考图又用上', await until(async () => (await promptOf(box)).includes('@参考图')) && (await edges(page)) === 1)
    // 断开后又写了描述，再撤销；删掉参考图卡；另选过模型
    await g.getByLabel(/^断开参考图/).click(); await until(async () => (await promptOf(box)) === old); await typeIn(page, g, '，新写的话'); await page.getByRole('button', { name: '撤销' }).last().click(); check('撤销断开不丢后来写的描述', await until(async () => { const t = await promptOf(box); return t.includes('@参考图') && t.endsWith('，新写的话') }) && (await edges(page)) === 1, await promptOf(box))
    const drop = async () => { await node(page, 'ref').first().click({ position: { x: 20, y: 12 } }); await page.keyboard.press('Delete') }
    await drop(); check('删掉参考图卡，也回到只按文字画', await until(async () => (await node(page, 'ref').count()) === 0 && !(await promptOf(box)).includes('@参考图')) && await g.getByText('Krea 2').isVisible() && await page.getByText('改回只按文字画').last().isVisible())
    await page.getByRole('button', { name: '撤销' }).last().click(); check('撤销删除，参考图和画法都回来', await until(async () => (await node(page, 'ref').count()) === 1 && (await edges(page)) === 1 && (await promptOf(box)).includes('@参考图')) && await g.getByText('Qwen Image 2.1').isVisible())
    await g.getByRole('button', { name: /^生图模型：/ }).click(); await page.getByRole('dialog', { name: '选择生图模型' }).getByRole('button', { name: 'FLUX.2 Klein' }).click(); await g.getByLabel(/^断开参考图/).click(); check('自己另选的模型，断开后留着', await until(async () => !(await promptOf(box)).includes('@参考图')) && await g.getByText('FLUX.2 Klein').isVisible())
    await page.getByRole('button', { name: '撤销' }).last().click(); await until(async () => (await edges(page)) === 1); await g.getByRole('button', { name: /^生图模型：/ }).click(); await page.getByRole('dialog', { name: '选择生图模型' }).getByRole('button', { name: 'Qwen Image 2.1' }).click(); await g.getByLabel(/^断开参考图/).click(); check('手动选回 Qwen，断开后也留着', await until(async () => !(await promptOf(box)).includes('@参考图')) && await g.getByText('Qwen Image 2.1').isVisible())
    // 以前就连着、但没用上的
    await page.keyboard.press('Escape'); await newCanvas(page, '空白画布 2'); await placeFlow(page, '快速文生图'); await page.getByRole('toolbar', { name: '快捷工具' }).getByRole('button', { name: '参考图' }).click(); await settle(page); await page.getByLabel('适应画布').click(); await settle(page); await node(page, 'ref').locator('[data-port=out]').click(); await node(page, 'gen').locator('[data-port=in]').click(); check('手动连线也不再拒绝', await until(async () => (await promptOf(node(page, 'gen').getByLabel('画面描述'))).includes('@参考图')) && !(await page.getByText('用不上参考图').count()))
    // 普通 Qwen 卡：自动改的能自动回来，自己选定的不动
    await page.keyboard.press('Escape'); await newCanvas(page, '空白画布 3'); const bar = page.getByRole('toolbar', { name: '快捷工具' }); await bar.getByRole('button', { name: '生图' }).click(); await settle(page); await bar.getByRole('button', { name: '参考图' }).click(); await settle(page); await page.getByLabel('适应画布').click(); await settle(page)
    const p = node(page, 'gen').first(); const way = (name) => p.getByRole('group', { name: '作画方式' }).getByRole('button', { name, exact: true }); const on = async (name) => (await way(name).getAttribute('aria-pressed')) === 'true'; const link = async () => { await node(page, 'ref').locator('[data-port=out]').click(); await p.locator('[data-port=in]').click(); await until(async () => (await edges(page)) === 1) }
    await link(); const auto = await until(() => on('改图')); await p.getByLabel(/^断开参考图/).click(); check('普通卡断开后回到文字生图', auto && await until(() => on('文字生图')))
    await link(); await way('按姿势').click(); await p.getByLabel(/^断开参考图/).click(); await until(async () => (await edges(page)) === 0); check('自己选定的作画方式，断开后不改', await on('按姿势'))
  })

scenario('模板', async ({ page, check, shot }) => {
    const cards = page.getByTestId('template'); const input = page.getByLabel('对 AI 助手说'); const composer = page.getByTestId('composer')
    const tpl = composer.getByRole('button', { name: '模板', exact: true }); const menu = page.getByRole('dialog', { name: '选择模板' })
    const tb = await tpl.boundingBox(); const send = await composer.getByRole('button', { name: '发送' }).boundingBox()
    check('模板按钮在对话框内、发送按钮左侧', tb.x + tb.width <= send.x && send.x - tb.x - tb.width < 12 && Math.abs(tb.y + tb.height / 2 - send.y - send.height / 2) < 1, JSON.stringify({ tb, send }))
    check('快捷按钮行没有提示词模板', (await page.getByRole('button', { name: '提示词模板' }).count()) === 0)
    await tpl.click(); check('没勾选时有引导', await page.getByText('还没有勾选模板').isVisible())
    await page.getByRole('button', { name: '去勾选模板' }).click()
    check('模板页只显示模板', (await page.getByRole('group', { name: '设置分类' }).getByRole('button', { name: '提示词模板' }).getAttribute('aria-pressed')) === 'true' && (await page.getByTestId('channel').count()) === 0 && (await page.getByRole('button', { name: '添加我的接口' }).count()) === 0)
    check('只留和生图有关的模板', (await cards.count()) === 13, String(await cards.count()))
    const names = (await cards.locator('label').allInnerTexts()).map((x) => x.trim())
    const need = ['角色设定撰写', '场景与美术设定', '角色设定参考表（胸口特写+全身三视图）', '6种基础表情胸像（2×3六宫格）', '分镜脚本导演', '剧情推演四宫格', '多机位九宫格', '25宫格连贯分镜', '图片提示词扩写', '剧照提示词', '产品三视图', '中英互译', '文案润色']
    check('内置模板名称齐全', need.every((n) => names.includes(n)), need.filter((n) => !names.includes(n)).join())
    check('没有「我要用」字样', !(await page.locator('body').innerText()).includes('我要用'))
    const card = (name) => cards.filter({ has: page.getByRole('checkbox', { name, exact: true }) }); const box = (name) => page.getByRole('checkbox', { name, exact: true })
    const side = await card('产品三视图').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el.querySelector('label')); const c = el.querySelector('input').getBoundingClientRect(); const t = [...el.querySelector('label').childNodes].find((n) => n.nodeType === 3); r.selectNode(t); const b = r.getBoundingClientRect(); return { gap: b.left - c.right, dy: Math.abs((b.top + b.bottom) / 2 - (c.top + c.bottom) / 2) } })
    check('勾选框在标题左侧同一行', side.gap > 0 && side.gap < 16 && side.dy < 3, JSON.stringify(side))
    await page.waitForTimeout(300); await shot('templates')
    await card('产品三视图').scrollIntoViewIfNeeded(); const row = await card('产品三视图').locator('label').boundingBox(); await page.mouse.click(row.x + row.width - 6, row.y + row.height / 2)
    check('点标题行直接勾选', (await box('产品三视图').isChecked()) && (await page.getByRole('dialog').count()) === 0)
    await box('产品三视图').click(); check('点勾选框取消', !(await box('产品三视图').isChecked()))
    await page.getByRole('button', { name: '查看模板：产品三视图' }).click(); const dlg = page.getByRole('dialog', { name: '产品三视图' })
    const body = await dlg.getByLabel('模板正文').innerText(); check('点说明打开正文，不改勾选', body.length > 100 && (await dlg.getByText('产品三视图').first().isVisible()) && !(await dlg.getByRole('checkbox').isChecked())); await page.waitForTimeout(250); await shot('template-dialog')
    check('正文弹窗也没有「我要用」', !(await dlg.innerText()).includes('我要用'))
    await dlg.getByRole('checkbox').check(); await dlg.getByLabel('关闭').click()
    await page.getByRole('group', { name: '模板分类' }).getByRole('button', { name: '分镜' }).click(); check('按分类筛选', (await cards.count()) === 4); await box('分镜脚本导演').check()

    await page.getByRole('tab', { name: 'AI 助手' }).click(); await tpl.click()
    check('只列已勾选的模板', (await menu.getByRole('button').allInnerTexts()).map((x) => x.trim()).join() === '分镜脚本导演,产品三视图', (await menu.getByRole('button').allInnerTexts()).join())
    const mb = await menu.boundingBox(); const cb = await composer.boundingBox(); check('模板菜单不挡对话框，与它同宽', mb.y + mb.height <= cb.y && Math.abs(mb.width - cb.width) < 3, JSON.stringify({ mb, cb })); await page.waitForTimeout(200); await shot('template-menu')
    await menu.getByRole('button', { name: '产品三视图' }).click(); check('正文填入对话框并可继续改', (await input.inputValue()) === body && (await input.evaluate((e) => e === document.activeElement)))
    await tpl.click(); await menu.getByRole('button', { name: '分镜脚本导演' }).click(); check('换模板时直接替换', (await input.inputValue()).startsWith('你是一名分镜师'))
    await input.fill('我的话'); await tpl.click(); await menu.getByRole('button', { name: '产品三视图' }).click(); check('不覆盖已经写的话', (await input.inputValue()) === `我的话\n\n${body}`)
    await page.getByRole('tab', { name: '设置' }).click(); await page.getByRole('tab', { name: 'AI 助手' }).click(); check('切标签页草稿还在', (await input.inputValue()).startsWith('我的话'))
    await page.waitForTimeout(1200); await page.reload(); await page.waitForSelector('[data-node-id]'); await tpl.click(); check('勾选刷新后还在', await menu.getByRole('button', { name: '分镜脚本导演' }).isVisible())
  })

scenario('帮我选模板', async ({ page, check, shot, be, ready }) => {
    const picks = page.getByTestId('messages').getByRole('group', { name: '筛选出的模板' }); const ask = page.getByLabel('你想做什么？')
    const open = async () => { await page.getByRole('tab', { name: '设置' }).click(); await page.getByRole('group', { name: '设置分类' }).getByRole('button', { name: '提示词模板' }).click(); await page.getByRole('button', { name: '帮我选模板' }).click() }
    await open(); check('没写需求时不能提交', await page.getByRole('button', { name: '开始选' }).isDisabled())
    await ask.fill('给奶茶店做一张开业海报'); await page.waitForTimeout(150); await shot('pick-form'); await page.getByRole('button', { name: '开始选' }).click(); await picks.waitFor()
    const sent = be.sent('POST', '/_studio/templates/pick')[0].body; check('由服务器挑选，带上 13 个模板', sent.need === '给奶茶店做一张开业海报' && sent.templates.length === 13 && Object.keys(sent.templates[0]).join() === 'id,name,intro')
    check('结果出现在 AI 助手对话里', (await page.getByRole('tab', { name: 'AI 助手' }).getAttribute('aria-selected')) === 'true' && (await page.getByTestId('messages').getByText('帮我选模板：给奶茶店做一张开业海报').isVisible()))
    const names = (await picks.locator('label').allInnerTexts()).map((x) => x.trim()); check('只列认识的模板', names.join() === '图片提示词扩写,文案润色', names.join())
    check('没有自动勾选', (await picks.locator('input:checked').count()) === 0); await page.waitForTimeout(200); await shot('pick-result')
    await picks.getByRole('checkbox', { name: '图片提示词扩写' }).check(); await page.getByTestId('composer').getByRole('button', { name: '模板', exact: true }).click(); check('勾选后进入模板菜单', (await page.getByRole('dialog', { name: '选择模板' }).getByRole('button').allInnerTexts()).join().trim() === '图片提示词扩写'); await page.keyboard.press('Escape')
    await page.waitForTimeout(1200); await page.reload(); await ready(); check('刷新后结果和勾选都在', await until(() => picks.getByRole('checkbox', { name: '图片提示词扩写' }).isChecked()))
    await open(); await ask.fill('zzz'); await ask.press('Enter'); await page.getByText('没有找到对得上的模板').waitFor(); check('对不上时如实说明', (await picks.count()) === 1)
    be.fail['POST /_studio/templates/pick'] = { status: 500, message: '挑选服务坏了' }; await open(); await ask.fill('海报'); await ask.press('Enter'); check('失败时说明原因，不用本地结果顶替', await until(() => page.getByText('没有收到回复：挑选服务坏了').isVisible()) && (await picks.count()) === 1)
  })

scenario('会话', async ({ page, check, shot, be, data, ready }) => {
    const bar = page.getByTestId('session-bar'); const title = () => bar.getByRole('heading').innerText(); const input = page.getByLabel('对 AI 助手说'); const list = page.getByTestId('messages')
    const history = bar.getByRole('button', { name: '历史记录' }); const items = page.getByRole('dialog', { name: '历史记录' }).getByTestId('session'); const done = (n) => page.getByTestId('suggestion').nth(n).waitFor()
    check('会话栏在消息上方', (await bar.boundingBox()).y < (await list.boundingBox()).y && (await title()) === '新会话')
    await bar.getByRole('button', { name: '新建会话' }).click(); await history.click(); check('空会话不重复新建', (await items.count()) === 1 && be.sent('POST', '/_studio/sessions').length === 0); await page.keyboard.press('Escape')
    await page.getByTestId('composer').locator('input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG }); await page.getByAltText('待发送图片').waitFor()
    await input.fill('雪山里的小屋'); await input.press('Enter'); await done(1); check('用第一句话命名', (await title()) === '雪山里的小屋' && be.sent('POST', '/_studio/sessions')[0].body.title === '雪山里的小屋', await title())
    await bar.getByRole('button', { name: '新建会话' }).click(); check('新会话是空的', (await title()) === '新会话' && (await page.getByTestId('chat-empty').isVisible()))
    // 回复途中切走，仍写回原会话
    be.slow['POST /_studio/chat'] = 1800; await input.fill('海边的灯塔'); await input.press('Enter'); await page.waitForTimeout(700); await history.click(); await page.waitForTimeout(150); await shot('sessions')
    check('历史列出两个会话', (await items.allInnerTexts()).map((x) => x.split('\n')[0].trim()).join() === '海边的灯塔,雪山里的小屋', (await items.allInnerTexts()).join())
    await items.filter({ hasText: '雪山里的小屋' }).click(); check('切换到以前的会话', (await title()) === '雪山里的小屋' && (await list.getByText('海边的灯塔').count()) === 0)
    await page.waitForTimeout(2000); check('别的会话的回复没有串进来', (await list.getByText('海边的灯塔').count()) === 0)
    await history.click(); await items.filter({ hasText: '海边的灯塔' }).click(); await done(1); check('切走期间回复写回原会话', (await list.locator('.anim-breathe').count()) === 0)
    await until(() => [...data.sessions.values()].every((s) => s.messages.length === 2 && !s.messages[1].streaming)); check('两个会话各存各的', [...data.sessions.values()].map((s) => `${s.title}${s.messages.length}`).join() === '雪山里的小屋2,海边的灯塔2', [...data.sessions.values()].map((s) => `${s.title}${s.messages.length}`).join())
    const puts = be.sent('PUT', '/_studio/sessions').length; await page.reload(); await ready(); check('刷新后还在当前会话', (await title()) === '海边的灯塔' && await until(async () => (await page.getByTestId('suggestion').count()) === 2))
    be.fail['GET /_studio/sessions/'] = { status: 500, message: '会话读不出来' }; await history.click(); await items.filter({ hasText: '雪山里的小屋' }).click(); check('会话读取失败有说明', await until(() => page.getByText('这个会话没有读到：会话读不出来').isVisible()))
    await input.fill('别覆盖我'); await input.press('Enter'); await page.waitForTimeout(1200); check('没读到时不能发，也不会覆盖历史', [...data.sessions.values()][0].messages.length === 2); await input.fill('')
    be.fail = {}; await list.getByRole('button', { name: '重试' }).click(); check('重试后内容和附图都在', await until(async () => (await page.getByTestId('suggestion').count()) === 2 && (await list.getByAltText('对话附图').count()) === 1)); await page.waitForTimeout(1200); check('只看不改时不回写', be.sent('PUT', '/_studio/sessions').length === puts, `${be.sent('PUT', '/_studio/sessions').length} / ${puts}`)
    await input.fill('回到一半就刷新'); await input.press('Enter'); await page.waitForTimeout(1100); await page.reload(); await ready(); check('回复途中刷新会写明中断', await until(() => list.getByText('这条回复没有写完').isVisible()) && (await list.locator('.anim-breathe').count()) === 0)
  })

scenario('工作流', async ({ page, check, shot }) => {
    const menu = page.getByRole('complementary', { name: '模板和工作流' }); const flow = (name) => flowTile(page, name)
    check('底部不再有工作流按钮', (await page.getByRole('toolbar', { name: '快捷工具' }).getByRole('button', { name: '工作流' }).count()) === 0)
    const open = async () => { await menu.getByRole('group', { name: '左侧内容' }).getByRole('button', { name: /^工作流/ }).click(); await page.getByTestId('workflow').first().waitFor() }
    const stat = async () => [await node(page, 'text').count(), await node(page, 'ref').count(), await node(page, 'gen').count(), await edges(page)]
    await open(); const names = (await page.getByTestId('workflow').evaluateAll((els) => els.map((e) => e.children[1].firstChild.textContent))).join()
    check('列出自带工作流', names === 'Qwen 文生图,快速文生图,自然人像,中文海报,电影风景,角色设定,MOSS 文生图,换画风,增加细节,同一角色换场景,电商产品,水墨,角色三视图,改图,局部改色,局部替换,移除物体,二次元插画,动漫头像,动漫风景,原创角色到三视图,照片转动漫,线稿上色,提取线稿,角色表情表,角色四格漫画,高清放大,出图后放大,抠图透明底,按姿势出图,按线稿出图', names); check('工作流小图都能显示', await until(() => menu.locator('[data-testid=workflow] img').evaluateAll((els) => els.filter((e) => e.src.includes('workflow-previews')).length === 31 && els.filter((e) => e.src.includes('workflow-previews')).every((e) => e.complete && e.naturalWidth > 0)))); check('按用途分组', (await menu.locator('section h3').allInnerTexts()).join() === '文生图,图生图,改图,二次元,放大,抠图,控制构图'); await shot('workflows')
    const search = menu.getByLabel('搜索模板和工作流')
    await search.fill('qwen 改'); check('按模型名和用途搜工作流', (await page.getByTestId('workflow').count()) >= 1 && await flow('局部改色').isVisible() && !(await flow('动漫头像').count())); await search.fill('')
    // 每套都在新的空白画布和已有内容的画布上各放一次
    const flows = [['MOSS 文生图', [0, 0, 1, 0]], ['改图', [0, 1, 1, 1]], ['角色设定', [0, 0, 1, 0]], ['角色三视图', [0, 1, 1, 1]], ['按姿势出图', [0, 1, 1, 1]]]
    const layout = () => page.evaluate(() => {
      const r = [...document.querySelectorAll('[data-node-id]')].map((e) => e.getBoundingClientRect()); const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
      const map = document.querySelector('[data-testid=minimap]').parentElement.getBoundingClientRect()
      return { clear: !r.some((a) => hit(a, map)), apart: r.every((a, i) => r.every((b, j) => i >= j || !hit(a, b))), seen: r.every((a) => a.left >= 264 && a.right <= innerWidth - 332 && a.top >= 52 && a.bottom <= innerHeight), n: r.length }
    })
    for (const [name, want] of flows) {
      const before = await stat(); await open(); await flow(name).click(); await page.waitForTimeout(600)
      const after = await stat(); check(`${name}：卡片和连线数量`, after.every((n, i) => n - before[i] === want[i]), JSON.stringify({ before, after }))
      let l; await until(async () => { l = await layout(); return l.apart && l.seen && l.clear }, 3000); check(`${name}：放在空白处并适应画面`, l.apart && l.seen && l.clear, JSON.stringify(l))
      if (name === '改图') check('放下的工作流写着名字，不能换画风和作画方式', (await node(page, 'gen').last().getByTestId('flow-name').innerText()).trim() === '改图' && !(await node(page, 'gen').last().getByRole('group', { name: '作画方式' }).count()) && !(await node(page, 'gen').last().getByLabel(/^(画风|模板)：/).count()))
      if (name === '改图') check('描述里引用的就是刚放下的参考图', (await promptOf(node(page, 'gen').last().getByLabel('画面描述'))).startsWith('@参考图 1 把光线'), await promptOf(node(page, 'gen').last().getByLabel('画面描述')))
      if (name === '角色设定') check('用角色设定画风', (await node(page, 'gen').last().getByTestId('flow-name').innerText()).trim() === '角色设定')
      await shot(`workflow-${flows.findIndex((f) => f[0] === name) + 1}`)
      await page.getByRole('button', { name: '撤销' }).last().click(); check(`${name}：可一次撤销`, (await stat()).join() === before.join())
    }
    // 不撤销，连续放：越放越多也不能重叠
    for (const [name] of flows) { await open(); await flow(name).click(); await page.waitForTimeout(450) }
    check('连续放几套也不重叠', (await layout()).apart, JSON.stringify(await layout())); await shot('workflow-added')
    await page.getByRole('button', { name: '角色设定与分镜' }).click(); await page.getByRole('button', { name: '新建空白画布' }).click(); await open(); await flow('改图').click(); await page.waitForTimeout(600)
    const l = await layout(); check('空白画布上也能放', l.apart && l.seen && l.n === 2, JSON.stringify(l)); await shot('workflow-empty')
  })

scenario('社区模板', async ({ page, check, shot, be }) => {
    const panel = page.getByRole('complementary', { name: '模板和工作流' }); const tiles = page.getByTestId('library-template'); const search = panel.getByLabel('搜索模板和工作流'); const cat = panel.getByLabel('模板分类')
    const sent = () => be.sent('POST', '/_studio/jobs').at(-1)?.body; const box = (n) => node(page, 'gen').nth(n).getByLabel('画面描述')
    check('模板有两百多个', await until(async () => (await tiles.count()) > 200), String(await tiles.count())); const all = await tiles.count()
    check('看得见的都有效果图', await until(() => tiles.locator('img').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().top < innerHeight).every((e) => e.complete && e.naturalWidth > 100)))); await shot('gallery')
    await cat.selectOption('美食'); const food = await tiles.count(); check('按分类筛选', food > 3 && food < 30); await cat.selectOption('')
    await search.fill('霜花'); check('按中文名搜索', (await tiles.count()) === 1 && await tiles.first().getByText('玻璃窗上的霜花').isVisible()); await shot('gallery-search')
    await cat.selectOption('美食'); check('分类里没有时能到全部分类找', await panel.getByRole('button', { name: '在全部分类里找' }).isVisible()); await panel.getByRole('button', { name: '在全部分类里找' }).click()
    await search.fill('水墨'); await panel.getByRole('group', { name: '左侧内容' }).getByRole('button', { name: /^工作流 \d/ }).click(); check('两页共用搜索', await flowTile(page, '水墨').isVisible()); await panel.getByRole('group', { name: '左侧内容' }).getByRole('button', { name: /^模板/ }).click()
    await search.fill('这个肯定没有'); check('搜不到时说明', await panel.getByText('没有找到「这个肯定没有」').isVisible())
    // 英文模板 → 中文 → 英文
    await search.fill('霜花'); await tiles.first().click(); await until(async () => (await node(page, 'gen').count()) === 2); const g = node(page, 'gen').nth(1); const en = await promptOf(box(1))
    check('放好后显示模板名，不能换，也不放占位图', (await g.getByTestId('flow-name').innerText()).trim() === '玻璃窗上的霜花' && !(await g.getByLabel(/^(画风|模板)：/).count()) && (await g.locator('img').count()) === (await g.getByTestId('flow-name').locator('img').count())); check('先放原文', en.startsWith('Macro of frost'), en)
    check('只放卡片，不自动出图', be.sent('POST', '/_studio/jobs').length === 0)
    await g.getByRole('button', { name: '换成中文' }).click(); check('英文换成中文', await until(async () => (await promptOf(box(1))).startsWith('清晨单层玻璃窗')), await promptOf(box(1))); await page.waitForTimeout(300); await shot('gallery-zh')
    await g.getByRole('button', { name: '换成英文' }).click(); check('再点换回英文', await until(async () => (await promptOf(box(1))) === en))
    // 改过之后先问
    await box(1).fill('一扇结霜的窗，窗外有灯'); await g.getByRole('button', { name: '换成英文' }).click(); await g.getByText('你改过这段描述').waitFor(); check('改过时先提醒，不直接换', (await promptOf(box(1))) === '一扇结霜的窗，窗外有灯'); await shot('gallery-ask')
    await g.getByRole('button', { name: '保留我的' }).click(); check('可以保留改动', !(await g.getByText('你改过这段描述').count()) && (await promptOf(box(1))) === '一扇结霜的窗，窗外有灯')
    await g.getByRole('button', { name: '换成英文' }).click(); await g.getByRole('button', { name: '换回模板描述' }).click(); check('确认后换回模板描述', await until(async () => (await promptOf(box(1))) === en)); await page.getByRole('button', { name: '撤销' }).last().click(); check('可以撤销', await until(async () => (await promptOf(box(1))) === '一扇结霜的窗，窗外有灯'))
    await g.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1); check('提交时只带服务器认识的模板编号', sent().templateId === 'image_krea2_turbo_t2i_int8' && !JSON.stringify(sent()).includes('k-photography'), JSON.stringify(sent()))
    check('自己写的描述没有译文按钮', !(await node(page, 'gen').first().getByRole('button', { name: /^换成/ }).count()))
    // 描述还没读到就切走，不能放进别的画布
    await page.route('**/templates/t/*.json', async (r) => { await new Promise((ok) => setTimeout(ok, 900)); await r.continue() }); await search.fill('锦鲤'); await tiles.first().click(); await page.getByRole('button', { name: '角色设定与分镜' }).click(); await page.getByRole('button', { name: /电商主图草稿/ }).first().click()
    const others = await node(page, 'gen').count(); check('读描述时切走画布，不会放错地方', await until(() => page.getByText(/画布已经切换/).isVisible()) && (await node(page, 'gen').count()) === others); await page.unroute('**/templates/t/*.json')
    await page.getByRole('button', { name: '电商主图草稿' }).click(); await page.getByRole('button', { name: /角色设定与分镜/ }).first().click(); await page.waitForTimeout(500)
    const count = await node(page, 'gen').count(); await search.fill('霜花'); await tiles.first().dragTo(page.getByTestId('stage'), { targetPosition: { x: 900, y: 120 } }); check('社区模板也能拖到画布', await until(async () => (await node(page, 'gen').count()) === count + 1))
    // 读不到时
    await page.route('**/templates/t/*.json', (r) => r.fulfill({ status: 200, body: '<html>' })); await search.fill('夜市烟火'); await tiles.first().click(); check('描述读不到时说明，不放空卡片', await until(() => page.getByText(/「夜市烟火摊位」没有读到/).isVisible()) && (await node(page, 'gen').count()) === count + 1)
  })

scenario('框选', async ({ page, check, shot, data }) => {
    const stage = page.getByTestId('stage'); const pos = () => page.locator('[data-node-id]').evaluateAll((els) => Object.fromEntries(els.map((e) => [e.dataset.nodeId, e.style.transform]))); const picked = page.getByText(/^已选 \d+ 张/)
    await page.getByLabel('适应画布').click(); await settle(page)
    const t = await node(page, 'text').boundingBox(); const r = await node(page, 'ref').boundingBox(); const g = await node(page, 'gen').boundingBox(); const w0 = await worldOf(page)
    const menus = () => page.evaluate(() => window.__menus.splice(0)); await page.evaluate(() => { window.__menus = []; window.addEventListener('contextmenu', (e) => window.__menus.push(e.defaultPrevented)) })
    const drag = async (x1, y1, x2, y2, alt = true) => { if (alt) await page.keyboard.down('Alt'); await page.mouse.move(x1, y1); await page.mouse.down(); await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 }); await page.mouse.move(x2, y2, { steps: 4 }); }; const drop = async () => { await page.mouse.up(); await page.keyboard.up('Alt') }
    // 碰到就算，不用整张框住
    const left = t.x - 12; await drag(left, t.y - 10, t.x + 30, r.y + 20); check('拖动时显示选框', await page.getByTestId('marquee').isVisible()); await shot('marquee'); await drop()
    check('碰到的两张都选中', await picked.isVisible() && (await picked.innerText()).startsWith('已选 2 张'), await picked.innerText().catch(() => '')); check('画布没有跟着移动', (await worldOf(page)) === w0);  await shot('group')
    await node(page, 'ref').locator('img').first().click({ button: 'right' }); check('右键是浏览器自己的菜单，不再用来框选', (await menus()).join() === 'false'); check('右键不影响已选的', await picked.isVisible())
    // 一起移动
    const p0 = await pos(); await page.mouse.move(t.x + 60, t.y + t.height - 6); await page.mouse.down(); await page.mouse.move(t.x + 90, t.y + t.height + 20, { steps: 5 }); await page.mouse.up(); const p1 = await pos()
    const xy = (s) => s.match(/-?[\d.]+(?=px)/g).map(Number); const delta = (id) => xy(p1[id]).map((v, i) => v - xy(p0[id])[i])
    check('拖一张，整组一起动', delta('t1')[0] > 10 && delta('t1').join() === delta('r1').join() && delta('n1').join() === '0,0', JSON.stringify([delta('t1'), delta('r1'), delta('n1')])); check('拖完仍然选着', await picked.isVisible())
    // Shift 加减
    await page.keyboard.down('Shift'); await page.mouse.click(g.x + g.width - 60, g.y + g.height - 4); check('Shift 点选加一张', (await picked.innerText()).startsWith('已选 3 张')); await page.mouse.click(g.x + g.width - 60, g.y + g.height - 4); check('再点一次去掉', (await picked.innerText()).startsWith('已选 2 张'))
    await drag(g.x + g.width + 10, g.y + 40, g.x + g.width - 20, g.y + 80); await drop(); check('Shift 框选加选', (await picked.innerText()).startsWith('已选 3 张')); await page.keyboard.up('Shift')
    // 删除与撤销
    const n = await edges(page); await page.keyboard.press('Delete'); check('Delete 整组删除', (await page.locator('[data-node-id]').count()) === 0 && await page.getByText('已删除 3 张卡片').isVisible()); await page.getByRole('button', { name: '撤销' }).last().click()
    check('一次撤销全部恢复，连线也在', (await page.locator('[data-node-id]').count()) === 3 && (await edges(page)) === n && JSON.stringify(await pos()) === JSON.stringify(p1)); check('恢复后保存到服务器', await until(() => data.canvases.get('friend01-c1').nodes.length === 3))
    // 取消
    await drag(left, t.y - 10, g.x + 40, g.y + 60); await drop(); await page.keyboard.press('Escape'); check('Esc 取消选择', !(await picked.count()))
    await drag(left, t.y - 10, t.x + 30, r.y + 20); await drop(); await stage.click({ position: { x: left, y: t.y - 70 } }); check('点空白处取消选择', !(await picked.count()))
    await drag(left, t.y - 30, left + 60, t.y + 10, false); await page.mouse.up(); check('左键拖空白仍是移动画布', (await worldOf(page)) !== w0 && !(await page.getByTestId('marquee').count()))
  })

scenario('一次多张', async ({ page, check, shot, be, data, ready }) => {
    const g = node(page, 'gen').first(); const count = g.getByRole('group', { name: '一次出几张' }); const past = g.getByRole('group', { name: '画过的图' }); const thumbs = past.getByRole('button'); const posts = () => be.sent('POST', '/_studio/jobs')
    const ratios = g.getByRole('group', { name: '画幅比例' }); check('七种比例', (await ratios.getByRole('button').allInnerTexts()).map((t) => t.trim()).join() === '1:1,3:4,2:3,9:16,4:3,3:2,16:9')
    for (const r of ['9:16', '2:3', '3:2']) { await ratios.getByRole('button', { name: r }).click(); await page.waitForTimeout(350); await shot(`ratio-${r.replace(':', 'x')}`) }
    await count.getByRole('button', { name: '4 张' }).click(); await g.getByRole('button', { name: '开始生成' }).click(); await until(() => posts().length === 1)
    check('一次提交 4 张', posts()[0].body.count === 4 && posts()[0].body.ratio === '3:2' && data.jobs.filter((j) => j.status === 'queued').length === 4, JSON.stringify(posts()[0].body))
    be.go('running'); await until(() => g.getByText('第 1 张，共 4 张').isVisible(), 9000); await shot('batch-running'); be.finishSome(1)
    check('先画好的先显示', await until(async () => (await g.getByAltText('自然人像作品').count()) === 1, 9000)); check('显示进行到第几张', await until(() => g.getByText('第 2 张，共 4 张').isVisible())); await page.waitForTimeout(400); await shot('batch-first')
    const first = await g.getByAltText('自然人像作品').getAttribute('src'); check('没画完时不提醒', !(await page.getByText(/画好了/).count())); be.go('done'); await g.getByRole('button', { name: '再画 4 张' }).waitFor({ timeout: 12000 })
    check('四张都在卡片上', (await thumbs.count()) === 4); check('正看着的图不会被后来的顶掉', (await g.getByAltText('自然人像作品').getAttribute('src')) === first); check('全部画完只提醒一次', await until(async () => (await page.getByText('「自然人像」4 张都画好了，已存入我的作品').count()) === 1)); await page.waitForTimeout(500); await shot('batch-done')
    await thumbs.first().click(); check('点小图换着看', (await thumbs.first().getAttribute('aria-pressed')) === 'true' && (await g.getByAltText('自然人像作品').getAttribute('src')) !== first)
    await until(() => data.canvases.get('friend01-c1').nodes.find((n) => n.id === 'n1').history?.length === 4); await page.waitForTimeout(900); await page.reload(); await ready(); check('刷新后历次结果和张数都在', await until(async () => (await thumbs.count()) === 4) && await g.getByRole('button', { name: '再画 4 张' }).isVisible())
    // 部分失败、部分取消、只排上几张
    be.failJob = '显存不够'; await count.getByRole('button', { name: '2 张' }).click(); await g.getByRole('button', { name: '再画 2 张' }).click(); await until(() => posts().length === 2); be.go('done')
    check('只坏一张时说明，好的照样留下', await until(() => g.getByTestId('gen-error').getByText('有 1 张没有画成：显存不够').isVisible(), 12000) && (await thumbs.count()) === 5); await shot('batch-part-failed')
    be.room = 3; await count.getByRole('button', { name: '4 张' }).click(); await g.getByRole('button', { name: '再画 4 张' }).click(); check('没全排上时说明', await until(() => page.getByText('只排上了 3 张：排队的任务太多了').isVisible()))
    be.go('running'); be.finishSome(1); const rest = g.getByRole('button', { name: '取消剩下 2 张' }); be.stage = 'queued'
    for (const j of data.jobs.filter((x) => x.status === 'running')) j.status = 'queued'
    check('可以取消剩下的', await until(() => rest.isVisible(), 9000)); await rest.click(); check('已画好的不受影响', await until(async () => (await g.getByRole('button', { name: '再画 4 张' }).isVisible()) && (await thumbs.count()) === 6) && data.jobs.filter((j) => j.status === 'cancelled').length === 2)
    await count.getByRole('button', { name: '1 张' }).click(); await g.getByRole('button', { name: '再画一张' }).click(); await until(() => posts().length === 4); check('只出一张时不带张数', !('count' in posts()[3].body))
  })

scenario('作品库', async ({ page, check, shot, be, data }) => {
    await page.getByRole('button', { name: '我的作品' }).first().click(); const box = page.getByRole('complementary', { name: '我的作品' }); const tiles = box.getByTestId('work'); const view = (name) => box.getByRole('group', { name: '作品分类' }).getByRole('button', { name }).click(); const sent = () => be.sent('POST', '/_studio/works/update').at(-1)?.body; const bar = box.getByRole('group', { name: '选中的作品' })
    await until(async () => (await tiles.count()) === 3); await page.waitForTimeout(500); await shot('works-all'); check('写明总数', await box.getByText('共 3 幅').isVisible())
    // 搜索
    await box.getByLabel('搜索作品').fill('斗笠 长剑'); check('按描述搜索', await until(async () => (await tiles.count()) === 1) && await box.getByText('找到 1 幅').isVisible()); await box.getByLabel('搜索作品').fill('没有这个'); check('搜不到时说明', await until(() => box.getByText('没有找到「没有这个」').isVisible())); await shot('works-none'); await box.getByLabel('清空搜索').click(); await until(async () => (await tiles.count()) === 3)
    // 收藏
    await view('收藏'); check('没有收藏时说明怎么收', await until(() => box.getByText('还没有收藏').isVisible())); await view('全部'); await until(async () => (await tiles.count()) === 3); await tiles.first().getByRole('button', { name: /^收藏/ }).click(); check('收藏送到服务器', await until(() => data.works[0].starred === true) && JSON.stringify(sent()) === JSON.stringify({ ids: ['friend01-w0'], starred: true }), JSON.stringify(sent()))
    await view('收藏'); check('收藏里只有收藏的', await until(async () => (await tiles.count()) === 1)); await view('全部'); await until(async () => (await tiles.count()) === 3)
    // 打包
    await tiles.nth(0).hover(); await box.getByRole('checkbox').nth(0).click(); await box.getByRole('checkbox').nth(1).click(); check('显示选了几幅', await bar.getByText('已选 2 幅').isVisible()); await page.waitForTimeout(200); await shot('works-picked')
    const [dl] = await Promise.all([page.waitForEvent('download'), bar.getByRole('button', { name: '打包下载' }).click()]); const zip = fs.readFileSync(await dl.path()); const heads = []; for (let at = 0; (at = zip.indexOf('PK\x03\x04', at, 'latin1')) >= 0; at++) heads.push(zip.subarray(at + 30, at + 30 + zip.readUInt16LE(at + 26)).toString())
    check('打包成一个压缩文件', /^画布工坊作品 \d{4}-\d\d-\d\d\.zip$/.test(dl.suggestedFilename()) && heads.length === 2 && heads.every((h) => /^0\d .+\.png$/.test(h)), heads.join()); fs.copyFileSync(await dl.path(), path.join(shots, 'works.zip'))
    // 删除、撤销、回收站
    await bar.getByRole('button', { name: '删除' }).click(); check('删除后不再显示', await until(async () => (await tiles.count()) === 1) && !(await bar.count())); check('说明能恢复', await page.getByText('2 幅作品已移到回收站，3 天内可以恢复').isVisible()); await view('回收站'); check('进了回收站，写着还剩几天', await until(async () => (await tiles.count()) === 2) && (await box.getByText('3 天后彻底删除').count()) === 2); await page.waitForTimeout(300); await shot('works-trash')
    check('回收站里不能拖到画布', (await tiles.first().getAttribute('draggable')) === 'false'); await tiles.first().getByLabel(/^预览/).click(); const dlg = page.getByRole('dialog'); check('回收站里预览只给恢复', await dlg.getByRole('button', { name: '恢复' }).isVisible() && !(await dlg.getByRole('button', { name: '下载原图' }).count())); await page.waitForTimeout(400); await shot('works-trash-preview'); await dlg.getByRole('button', { name: '恢复' }).click()
    check('恢复一幅', await until(async () => (await tiles.count()) === 1) && data.works.filter((w) => w.deletedAt).length === 1); await tiles.first().hover(); await tiles.first().getByRole('button', { name: /^恢复/ }).click(); check('都恢复后回收站空了', await until(() => box.getByText('回收站是空的').isVisible())); await view('全部'); check('恢复后回到作品里', await until(async () => (await tiles.count()) === 3))
    // 预览窗口里收藏、删除、撤销
    await tiles.nth(1).getByLabel(/^预览/).click(); await dlg.getByRole('button', { name: '收藏', exact: true }).click(); check('预览里收藏', await until(() => dlg.getByRole('button', { name: '已收藏' }).isVisible())); await page.waitForTimeout(400); await shot('work-preview'); await dlg.getByRole('button', { name: '删除' }).click(); await until(async () => (await tiles.count()) === 2); await page.getByRole('button', { name: '撤销' }).last().click(); check('预览里删除可以撤销', await until(async () => (await tiles.count()) === 3))
    be.fail['POST /_studio/works/update'] = { status: 500, message: '写不进去' }; await tiles.nth(2).getByRole('button', { name: /^收藏/ }).click(); check('收藏没存上时说明并换回来', await until(() => page.getByText('收藏没有保存：写不进去').isVisible()) && await until(async () => (await tiles.nth(2).getByRole('button', { name: /收藏/ }).getAttribute('aria-pressed')) === 'false'))
    be.fail = {}; be.fail['GET /_studio/works'] = { status: 500, message: '作品服务坏了' }; await view('收藏'); check('读不到时说明原因', await until(() => box.getByRole('alert').getByText('作品没有读到：作品服务坏了').isVisible()) && !(await box.getByText('还没有收藏').count())); be.fail = {}; await box.getByRole('button', { name: '重试' }).click(); check('重试后读到', await until(async () => (await tiles.count()) === 2))
  })

scenario('作品翻页', async ({ page, check, ready }) => {
    await ready(); await page.getByRole('button', { name: '我的作品' }).first().click(); const box = page.getByRole('complementary', { name: '我的作品' }); const tiles = box.getByTestId('work'); await until(async () => (await tiles.count()) === 60)
    check('先读一页，写明总数', (await tiles.count()) === 60 && await box.getByText('共 133 幅').isVisible()); const more = box.getByRole('button', { name: '显示更早的作品' }); await more.click(); await until(async () => (await tiles.count()) === 120); await more.click(); check('翻到底', await until(async () => (await tiles.count()) === 133) && !(await more.count()))
    await tiles.first().hover(); await box.getByRole('checkbox').first().click(); await box.getByRole('button', { name: '删除', exact: true }).click(); check('删掉一幅后总数跟着变', await until(() => box.getByText('共 132 幅').isVisible()))
  }, { setup: (be) => { const d = be.users.friend01.data; const [w] = d.works; for (let i = 0; i < 130; i++) d.works.push({ ...w, id: `old${i}`, jobId: `oldj${i}`, createdAt: w.createdAt - (i + 40) * 3600e3 }) } })

scenario('我的模板', async ({ page, check, shot, be, data, ready }) => {
    const panel = page.getByRole('complementary', { name: '模板和工作流' }); const tiles = page.getByTestId('library-template'); const scope = (name) => panel.getByRole('group', { name: '模板范围' }).getByRole('button', { name, exact: true }).click(); const g = node(page, 'gen').first(); const dlg = page.getByRole('dialog', { name: '存为模板' })
    await until(async () => (await tiles.count()) > 200); await scope('我的模板'); check('还没存过时说明怎么存', await panel.getByText('还没有存过').isVisible()); await shot('mine-empty')
    check('没画过的卡不能存模板', !(await g.getByRole('button', { name: '存为模板' }).count())); await g.getByRole('button', { name: '9:16' }).click(); await g.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1); be.go('done'); await g.getByRole('button', { name: '存为模板' }).click({ timeout: 12000 })
    check('先给出名字', (await dlg.getByLabel('模板名').inputValue()) === '雨后的江南石板桥'); check('朋友看不到「所有人可用」', !(await dlg.getByText('所有人可用').count())); await page.waitForTimeout(400); await shot('mine-save'); await dlg.getByLabel('模板名').fill('江南雨景'); be.fail['POST /_studio/my-templates'] = { status: 400, message: '效果图没有取到' }; await dlg.getByRole('button', { name: '保存' }).click(); check('没存上时说明，填的还在', await until(() => dlg.getByRole('alert').getByText('效果图没有取到').isVisible()) && (await dlg.getByLabel('模板名').inputValue()) === '江南雨景'); be.fail = {}
    await dlg.getByRole('button', { name: '保存' }).click(); check('存好后出现在我的模板', await until(async () => (await tiles.count()) === 1 && await tiles.first().getByText('江南雨景').isVisible())); const body = be.sent('POST', '/_studio/my-templates').at(-1).body; check('存的是描述和设定，不带参考图', body.card.ratio === '9:16' && body.card.styleId === 'portrait' && !JSON.stringify(body.card).includes('江南石桥') && body.image === data.jobs[0].url, JSON.stringify(body)); await until(() => tiles.locator('img').evaluate((e) => e.naturalWidth > 0)); await shot('mine-saved')
    // 用、收藏、改名、删除
    const n = await node(page, 'gen').count(); await tiles.first().click(); await until(async () => (await node(page, 'gen').count()) === n + 1); const copy = node(page, 'gen').nth(n); check('点一下放到画布，比例和名字都对', (await copy.getByTestId('flow-name').getAttribute('title')) === '模板：江南雨景' && (await copy.getByRole('button', { name: '9:16' }).getAttribute('aria-pressed')) === 'true' && be.sent('POST', '/_studio/jobs').length === 1); await page.waitForTimeout(600); await shot('mine-placed'); await tiles.first().dragTo(page.getByTestId('stage'), { targetPosition: { x: 850, y: 150 } }); check('也能拖到画布', await until(async () => (await node(page, 'gen').count()) === n + 2))
    await scope('全部'); await until(async () => (await tiles.count()) > 200); await panel.getByLabel('搜索模板和工作流').fill('霜花'); await tiles.first().hover(); await panel.getByRole('button', { name: '收藏模板 玻璃窗上的霜花' }).click(); check('收藏社区模板', await until(() => data.stars.length === 1)); await panel.getByLabel('搜索模板和工作流').fill(''); await scope('收藏'); check('收藏里只有收藏的', (await tiles.count()) === 1 && await tiles.first().getByText('玻璃窗上的霜花').isVisible()); await shot('starred'); await panel.getByRole('button', { name: '取消收藏模板 玻璃窗上的霜花' }).click(); check('取消收藏', await until(() => panel.getByText('还没有收藏').isVisible()) && data.stars.length === 0)
    await scope('我的模板'); await panel.getByLabel('搜索模板和工作流').fill('霜花'); check('我的模板里搜不到时能到全部里找', await panel.getByRole('button', { name: '在全部模板里找' }).isVisible()); await panel.getByLabel('搜索模板和工作流').fill(''); await tiles.first().hover(); await panel.getByRole('button', { name: '修改模板 江南雨景' }).click(); const edit = page.getByRole('dialog', { name: '模板信息' }); await edit.getByLabel('模板名').fill('雨巷'); await page.waitForTimeout(300); await shot('mine-edit'); await edit.getByRole('button', { name: '保存' }).click(); check('改名', await until(() => tiles.first().getByText('雨巷').isVisible()))
    await page.waitForTimeout(1200); await tiles.first().hover(); await panel.getByRole('button', { name: '修改模板 雨巷' }).click(); await edit.getByRole('button', { name: '删除', exact: true }).click(); check('删除前先问', await edit.getByText('删掉以后不能恢复').isVisible() && be.mine.length === 1); await edit.getByRole('button', { name: '删除模板' }).click(); check('删除模板', await until(async () => be.mine.length === 0 && (await tiles.count()) === 0))
    await page.reload(); await ready(); await page.waitForTimeout(800); const broken = await page.evaluate(() => [...document.querySelectorAll('[data-node-type=gen] img')].filter((e) => e.complete && !e.naturalWidth).length); check('模板删了，画布上的卡片没有破图', broken === 0 && !(await page.getByText('图片没有加载出来').count()), String(broken)); await shot('mine-deleted-card')
  })

scenario('我的模板存参考图', async ({ page, check, be, data }) => {
    await page.getByRole('button', { name: /生图模型：/ }).first().click(); await page.getByRole('dialog', { name: '选择生图模型' }).getByRole('button', { name: /Qwen/ }).first().click(); const g = node(page, 'gen').first(); await g.getByRole('button', { name: '改图', exact: true }).click(); await typeIn(page, g, '，把天空换成黄昏'); await g.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1); be.go('done'); await g.getByRole('button', { name: '存为模板' }).click({ timeout: 12000 }); const dlg = page.getByRole('dialog', { name: '存为模板' }); check('说明参考图不会存进去', await dlg.getByText('参考图不会存进去').isVisible()); await dlg.getByRole('button', { name: '保存' }).click(); await until(() => be.mine.length === 1); check('记下要参考图和作画方式', be.mine[0].card.needsRef === true && be.mine[0].card.mode === 'edit', JSON.stringify(be.mine[0].card))
    const refs = await node(page, 'ref').count(); const n = await edges(page); const panel = page.getByRole('complementary', { name: '模板和工作流' }); await panel.getByRole('group', { name: '模板范围' }).getByRole('button', { name: '我的模板' }).click(); await page.getByTestId('library-template').first().click(); check('放下时带一张空的参考图卡', await until(async () => (await node(page, 'ref').count()) === refs + 1 && (await edges(page)) === n + 1)); check('放下的模板写着名字，不能再存一遍', await node(page, 'gen').nth(1).getByTestId('flow-name').isVisible())
    void data
  })

scenario('管理员共享模板', async ({ page, check, shot, be, ctx }) => {
    const panel = page.getByRole('complementary', { name: '模板和工作流' }); const g = node(page, 'gen').first(); await g.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1); be.go('done'); await g.getByRole('button', { name: '存为模板' }).click({ timeout: 12000 }); const dlg = page.getByRole('dialog', { name: '存为模板' }); await dlg.getByLabel('模板名').fill('大家用的雨景'); await dlg.getByRole('checkbox').check(); await page.waitForTimeout(300); await shot('mine-share'); await dlg.getByRole('button', { name: '保存' }).click(); check('存成所有人可用', await until(() => be.mine[0]?.shared === true)); check('磁贴写明所有人可用', await until(() => panel.getByTestId('library-template').first().getByText('所有人可用').isVisible()))
    await ctx.clearCookies(); await ctx.addCookies([{ name: 'studio', value: be.signIn('friend01'), url: be.origin }]); await page.reload(); await page.waitForSelector('[data-node-id]'); const tile = panel.getByTestId('library-template').filter({ hasText: '大家用的雨景' }); check('朋友看得到，写着管理员提供', await until(() => tile.getByText('管理员提供').isVisible())); check('朋友不能改', !(await panel.getByRole('button', { name: '修改模板 大家用的雨景' }).count())); await panel.getByRole('group', { name: '模板范围' }).getByRole('button', { name: '我的模板' }).click(); check('不算朋友自己的模板', await panel.getByText('还没有存过').isVisible())
  }, { user: 'admin' })

scenario('收藏读不到', async ({ page, check, be, ready }) => {
    await ready(); const panel = page.getByRole('complementary', { name: '模板和工作流' }); check('说明原因，其他模板照常', await until(() => panel.getByText('收藏和我的模板没有读到：模板库坏了').isVisible()) && await until(async () => (await page.getByTestId('library-template').count()) > 200)); check('这时不给收藏按钮', !(await panel.getByRole('button', { name: /^收藏模板/ }).count())); be.fail = {}; await panel.getByRole('button', { name: '重新读取' }).click(); check('重读后恢复', await until(async () => (await panel.getByRole('button', { name: /^收藏模板/ }).count()) > 200))
  }, { setup: (be) => { be.fail = { 'GET /_studio/my-templates': { status: 500, message: '模板库坏了' } } } })

scenario('放大和抠图', async ({ page, check, shot, be, data }) => {
    const menu = page.getByRole('complementary', { name: '模板和工作流' }); const place = async (name) => { await menu.getByRole('group', { name: '左侧内容' }).getByRole('button', { name: /^工作流/ }).click(); await page.getByTestId('workflow').filter({ has: page.getByText(name, { exact: true }) }).click(); await page.waitForTimeout(600) }
    const sent = () => be.sent('POST', '/_studio/jobs').at(-1)?.body; const file = { name: 'a.png', mimeType: 'image/png', buffer: PNG }
    await page.getByRole('button', { name: '角色设定与分镜' }).click(); await page.getByRole('button', { name: '新建空白画布' }).click(); await place('高清放大'); const up = node(page, 'gen').first()
    check('放大卡没有描述和画幅', !(await up.getByLabel('画面描述').count()) && !(await up.getByRole('group', { name: '画幅比例' }).count()) && await up.getByText('SeedVR2').isVisible()); check('写明首次要多等', await up.getByText('开机后第一次用要多等').isVisible())
    await up.getByRole('button', { name: '开始放大' }).click(); check('没放图时说明，不提交', await page.getByText('前面那张卡还没有图，先放一张或先画出来').isVisible() && !be.sent('POST', '/_studio/jobs').length)
    await node(page, 'ref').first().locator('input[type=file]').setInputFiles(file); await node(page, 'ref').first().getByRole('button', { name: '换图' }).waitFor(); await up.getByRole('button', { name: '4 倍' }).click(); await shot('upscale'); await up.getByRole('button', { name: '开始放大' }).click()
    await until(() => be.sent('POST', '/_studio/jobs').length === 1); check('放大只送图和倍数', sent().mode === 'upscale' && sent().factor === 4 && sent().references.length === 1 && sent().prompt === '' && sent().source === 'shared', JSON.stringify(sent()))
    be.go('done'); check('放大后能和原图对比', await until(() => up.getByLabel('拖动对比原图和结果').isVisible(), 15000)); const result = be.images.filter((u) => u.includes('/comfy-asset/')); check('画布上只取预览图，不取几兆的原图', result.some((u) => u.endsWith('?view=1')) && !result.some((u) => !u.includes('?')), result.join()); await shot('upscale-done')
    await page.getByRole('tab', { name: /我的任务/ }).click(); check('任务里叫高清放大', await page.locator('[data-testid=job]').first().getByText(/高清放大/).first().isVisible())
    await page.waitForTimeout(900); await page.reload(); await page.waitForSelector('[data-node-id]'); check('刷新后还是放大卡，倍数还在', (await node(page, 'gen').first().getByRole('button', { name: '4 倍' }).getAttribute('aria-pressed')) === 'true')
    await place('抠图透明底'); const cut = node(page, 'gen').nth(1); await node(page, 'ref').nth(1).locator('input[type=file]').setInputFiles(file); await node(page, 'ref').nth(1).getByRole('button', { name: '换图' }).waitFor(); await cut.getByRole('button', { name: '开始抠图' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 2)
    check('抠图不带倍数', sent().mode === 'cutout' && !('factor' in sent()), JSON.stringify(sent())); be.go('done'); check('抠图结果垫棋盘格', await until(() => cut.locator('.checker').isVisible(), 15000)); await shot('cutout-done')
    await place('出图后放大'); check('生图卡直接连着放大卡', (await node(page, 'gen').count()) === 4 && (await edges(page)) === 3 && (await node(page, 'ref').count()) === 2); await shot('draw-upscale'); await node(page, 'gen').nth(3).getByRole('button', { name: '开始放大' }).click(); check('前面还没画时说明', await page.getByText('前面那张卡还没有图').isVisible())
    await node(page, 'gen').nth(2).getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 3); be.go('done'); await node(page, 'gen').nth(2).getByRole('button', { name: '再画一张' }).waitFor({ timeout: 15000 }); await node(page, 'gen').nth(3).getByRole('button', { name: '开始放大' }).click(); check('画好就能放大，送的是原图', await until(() => sent().mode === 'upscale' && be.sent('POST', '/_studio/jobs').length === 4) && sent().references[0].url === data.works[0].url, JSON.stringify(sent())); be.go('done'); await node(page, 'gen').nth(3).getByLabel('拖动对比原图和结果').waitFor({ timeout: 15000 })
    await node(page, 'gen').nth(2).getByRole('button', { name: '再画一张' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 5); be.go('done'); await node(page, 'gen').nth(2).getByRole('button', { name: '再画一张' }).waitFor({ timeout: 15000 }); const newest = data.works[0].url; await node(page, 'gen').nth(3).getByRole('button', { name: '再做一次' }).click(); check('重画后放大的是新的那张', await until(() => be.sent('POST', '/_studio/jobs').length === 6) && sent().references[0].url === newest, JSON.stringify([sent().references, newest]))
  })

scenario('引用节点', async ({ page, check, shot, be }) => {
    const input = page.getByLabel('对 AI 助手说'); const list = page.getByRole('listbox', { name: '引用画布卡片' }); const last = () => be.sent('POST', '/_studio/chat').at(-1)?.body
    await input.click(); await page.keyboard.type('@'); check('输入 @ 列出三类卡片', (await list.getByRole('option').count()) === 3); await page.waitForTimeout(200); await shot('mention')
    await page.keyboard.type('创意'); check('继续输入可筛选', (await list.getByRole('option').count()) === 1); await page.keyboard.press('Enter'); check('插入引用标记', (await input.inputValue()) === '@创意描述 ')
    await page.keyboard.type('配上@'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await page.keyboard.type('的感觉，画成冬天')
    check('可引用多张', (await input.inputValue()) === '@创意描述 配上@江南石桥 的感觉，画成冬天', await input.inputValue()); check('显示会一起发送的卡片', (await page.getByRole('group', { name: '会一起发送的卡片' }).locator('> span').count()) === 2); await shot('mention-ready')
    // 选好之后改名，引用仍然有效
    await node(page, 'text').getByLabel('卡片标题').fill('新名字'); await node(page, 'text').getByLabel('文本内容').fill('一只橘猫趴在窗台上看雨')
    await input.press('Enter'); await page.getByTestId('suggestion').nth(1).waitFor(); const [a, b] = last().references
    check('发出文本卡的实际内容', a.nodeId === 't1' && a.label === '创意描述' && a.text === '一只橘猫趴在窗台上看雨' && !a.image, JSON.stringify(a)); check('发出参考图本身', b.nodeId === 'r1' && b.image?.startsWith('data:image/png;base64,') && b.image.length > 1000 && b.text.includes('60%'), JSON.stringify(b).slice(0, 160)); await shot('mention-reply')
    check('引用只有契约里的字段', Object.keys(b).sort().join() === 'image,label,nodeId,text', Object.keys(b).join()); check('发送后清空', (await input.inputValue()) === '')
    await page.getByRole('button', { name: '角色设定与分镜' }).click(); await page.getByRole('button', { name: /电商主图草稿/ }).first().click(); await page.waitForTimeout(500)
    await page.getByLabel('引用画布卡片').click(); await page.keyboard.type('电商'); await page.keyboard.press('Tab'); await page.keyboard.type('写三个分镜'); await input.press('Enter'); await page.getByRole('button', { name: '一键填入选中生图卡' }).nth(5).waitFor()
    check('成图和出图描述一起发出', last().references[0].image?.startsWith('data:image/') && last().references[0].text.includes('釉色茶罐摆在圆形展台上'), last().references[0].text)
    // 图片取不到：不能只发名字
    const count = be.sent('POST', '/_studio/chat').length; await page.route('**/_studio/assets/**', (r) => r.fulfill({ status: 500 })); await page.getByLabel('引用画布卡片').click(); await page.keyboard.type('电商'); await page.keyboard.press('Tab'); await page.keyboard.type('换个颜色'); await input.press('Enter')
    check('图片取不到时不发送并说明', await until(() => page.getByText(/没有收到回复：引用的「电商产品生图」图片没有取到/).isVisible()) && be.sent('POST', '/_studio/chat').length === count); await page.unroute('**/_studio/assets/**')
    await input.fill('@'); await page.keyboard.type('卖点'); await page.keyboard.press('Enter'); await node(page, 'text').click({ position: { x: 20, y: 130 } }); await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Delete')
    await input.press('Enter'); check('引用的卡片已删时不发送', (await page.getByText('对应的卡片已经删掉了').isVisible()) && (await input.inputValue()).startsWith('@卖点文案'))
    await input.fill('a@'); await page.keyboard.press('Escape'); check('Esc 关闭列表', (await list.count()) === 0)
  })

scenario('画布管理与作品', async ({ page, check, shot, be, data, ready }) => {
    const menu = page.getByRole('button', { name: '角色设定与分镜' })
    await menu.click(); await page.getByRole('button', { name: /电商主图草稿/ }).first().click(); await page.waitForTimeout(900); await shot('canvas2'); check('切换画布', (await node(page, 'gen').count()) === 2)
    await page.getByRole('button', { name: '电商主图草稿' }).click(); await page.getByRole('button', { name: '新建空白画布' }).click(); await page.waitForTimeout(300); await shot('empty'); check('空白画布有引导', await page.getByText('从哪里开始都可以').isVisible()); check('新画布建到服务器', await until(() => data.canvases.size === 3))
    await page.getByRole('button', { name: '我的作品' }).first().click(); await page.waitForTimeout(400)
    await page.getByTestId('work').first().dragTo(page.getByTestId('stage'), { targetPosition: { x: 600, y: 200 } }); check('作品拖入画布', (await node(page, 'ref').count()) === 1)
    await page.getByLabel(/^预览/).nth(2).click(); await page.waitForTimeout(700); await shot('preview'); check('预览原图', await page.getByRole('button', { name: '放入画布作参考图' }).isVisible())
    const [dl] = await Promise.all([page.waitForEvent('download'), (async () => { await page.getByRole('dialog').getByRole('button', { name: '下载图片' }).click(); await page.getByRole('dialog', { name: '选择图片格式' }).getByRole('button', { name: /^PNG/ }).click() })()]); check('预览里下载', dl.suggestedFilename().endsWith('.png'))
    await page.getByRole('button', { name: '放入画布作参考图' }).click(); await page.getByLabel('关闭我的作品').click(); check('按钮放入画布', (await node(page, 'ref').count()) === 2)
    await page.getByRole('tab', { name: '我的任务' }).click(); await page.getByRole('button', { name: '定位卡片' }).first().click(); await page.waitForTimeout(600); check('定位会切回所在画布', (await node(page, 'gen').count()) === 2)
    await page.getByLabel('收起左侧面板').click(); await page.getByLabel('收起右侧面板').click(); await page.getByLabel('适应画布').click(); await page.waitForTimeout(600); await shot('collapsed'); check('面板可收起', await page.getByLabel('展开左侧面板').isVisible())
    const strip = await page.evaluate(() => [...document.querySelectorAll('main button, main aside')].filter((e) => !e.closest('[data-testid=stage]') && e.getBoundingClientRect().left < 200).map((e) => e.getAttribute('aria-label')))
    check('左侧收起后只剩展开按钮', strip.join() === '展开左侧面板', strip.join())
    await page.getByLabel('展开左侧面板').click(); check('展开后模板库不变', await until(async () => (await page.getByTestId('library-template').count()) > 200))
    const blank = () => [...data.canvases.values()].find((c) => c.name === '空白画布 1'); check('服务器换了编号也能接着存', await until(() => blank()?.nodes.length === 2) && be.sent('POST', '/_studio/canvases').length === 1)
    await page.getByRole('button', { name: '电商主图草稿' }).click(); await page.getByRole('button', { name: /空白画布 1/ }).first().click(); await page.waitForTimeout(300); await page.reload(); await ready(); check('刷新后回到上次的画布，内容还在', (await node(page, 'ref').count()) === 2)
    await page.getByRole('button', { name: '空白画布 1' }).click(); await page.getByRole('dialog', { name: '切换画布' }).getByText('空白画布 1').hover(); await page.getByLabel('删除 空白画布 1').click(); check('删除同步到服务器', await until(() => data.canvases.size === 2)); await page.getByRole('button', { name: '撤销' }).last().click(); check('撤销删除会重新建回去', await until(() => blank()?.nodes.length === 2))
  })

scenario('新账号', async ({ page, check, data }) => {
    await page.getByText('从哪里开始都可以').waitFor(); check('没有画布时给一张空白的，不塞示例', (await page.locator('[data-node-id]').count()) === 0)
    await page.getByRole('button', { name: '放入一条示例链路' }).click(); check('手动放入示例链路后保存', await until(() => [...data.canvases.values()][0]?.nodes.length === 3))
    await page.getByRole('button', { name: '我的作品' }).first().click(); check('没有作品时如实说明', await page.getByText('还没有作品').isVisible())
  }, { setup: (be) => Object.assign(be.users.friend01.data, { canvases: new Map(), jobs: [], works: [] }) })

scenario('窄屏', async ({ page, check, shot }) => {
    await shot('narrow')
    const over = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight)
    check('无页面滚动条', !over)
    for (const width of [1440, 1280, 1100, 820]) {
      await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(250)
      const bar = await page.getByRole('toolbar', { name: '快捷工具' }).boundingBox(); const map = await page.getByTestId('minimap').boundingBox()
      check(`${width} 宽时工具条不压小地图`, bar.x > map.x + map.width, JSON.stringify({ bar, map })); await shot(`toolbar-${width}`)
    }
    await page.setViewportSize({ width: 1440, height: 900 }); await page.getByLabel('切换到深色').click(); await page.getByLabel(/展开右侧面板/).click().catch(() => {}); await page.getByRole('tab', { name: '设置' }).click(); await page.waitForTimeout(400); await shot('settings-dark')
    await page.getByRole('group', { name: '设置分类' }).getByRole('button', { name: '提示词模板' }).click(); await page.waitForTimeout(200); await shot('templates-dark')
    await page.getByRole('tab', { name: 'AI 助手' }).click(); await page.getByRole('button', { name: /^对话模型：/ }).click(); await page.waitForTimeout(300); await shot('picker-dark')
  }, { width: 820, height: 1000 })

scenario('图生图和改图', async ({ page, check, shot, be }) => {
  await page.getByTestId('stage').getByRole('button', { name: '参考图' }).click(); await settle(page); const ref = node(page, 'ref').last(); await putImage(ref)
  await page.getByRole('button', { name: '文字生图' }).click(); await settle(page); const card = node(page, 'gen').last()
  const modes = card.getByRole('group', { name: '作画方式' }); const press = (name) => modes.getByRole('button', { name, exact: true }).click()
  const words = await card.innerText(); check('拆成图生图和改图，不再叫智能编辑', (await modes.getByRole('button').allInnerTexts()).join().startsWith('文字生图,图生图,改图') && !words.includes('智能编辑'), await modes.innerText())
  await press('图生图'); check('图生图给画风预设，可以选比例', await card.getByRole('group', { name: '画风预设' }).isVisible() && await card.getByRole('group', { name: '出图比例' }).isVisible()); await shot('mode-i2i')
  await press('改图'); check('改图给改图预设，跟着原图比例', (await card.getByRole('group', { name: '改图预设' }).getByRole('button').count()) === 6 && !(await card.getByRole('group', { name: '出图比例' }).count()))
  // 要参考图的方式：没连、没 @、只有 @ 都先说明，不提交
  const go = () => card.getByRole('button', { name: '开始生成' }).click(); const sent = () => be.sent('POST', '/_studio/jobs')
  await typeIn(page, card, '把天空换成黄昏'); await go(); check('没连参考图时说明', await page.getByText(/「改图」需要参考图：先把放好图的参考图卡连过来/).isVisible() && !sent().length)
  await ref.locator('[data-port="out"]').click(); await card.locator('[data-port="in"]').click(); check('没 @ 的参考图标出来', await card.getByRole('button', { name: /^在描述里 @/ }).isVisible()); await shot('edit-not-used')
  await go(); check('连了但没 @ 时说明，不提交', await page.getByText('连着的参考图还没有在描述里 @ 到').isVisible() && !sent().length)
  await page.getByRole('button', { name: /^加上 @/ }).click(); check('一键加上 @', await until(async () => (await promptOf(card.getByLabel('画面描述'))).startsWith('@参考图')), await promptOf(card.getByLabel('画面描述')))
  await go(); check('@ 到以后能提交', await until(() => sent().length === 1) && sent()[0].body.mode === 'edit' && sent()[0].body.references.length === 1 && !('outRatio' in sent()[0].body), JSON.stringify(sent()[0]?.body)); be.go('done')
  await card.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 }); check('改图能拖动对比', await card.getByLabel('拖动对比原图和结果').isVisible()); await shot('edit-done')
  await press('图生图'); await card.getByRole('group', { name: '画风预设' }).getByRole('button', { name: '水彩' }).click(); check('预设保留 @', /^@参考图\S* 把整张图重画成水彩/.test(await promptOf(card.getByLabel('画面描述'))) || (await promptOf(card.getByLabel('画面描述'))).includes('水彩'), await promptOf(card.getByLabel('画面描述')))
  await card.getByRole('button', { name: '再画一张' }).click(); await until(() => sent().length === 2); be.go('done'); await card.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 }); check('图生图没有拖动对比', !(await card.getByLabel('拖动对比原图和结果').count()))
  await card.getByRole('button', { name: /^生图模型：/ }).click(); await page.getByRole('dialog', { name: '选择生图模型' }).getByRole('button', { name: 'Krea 2', exact: true }).click(); check('换成 Krea 后不再显示图生图和改图', await until(async () => !(await card.getByRole('group', { name: '改图预设' }).count())))
})

scenario('新模型', async ({ page, check, shot, be }) => {
  const card = node(page, 'gen').last(); const ref = node(page, 'ref').last()
  const pick = async (name) => { await card.getByRole('button', { name: /^生图模型：/ }).click(); await page.getByRole('dialog', { name: '选择生图模型' }).getByRole('button', { name, exact: true }).click() }
  const options = async () => { await card.getByRole('button', { name: /^生图模型：/ }).click(); const all = (await page.getByRole('dialog', { name: '选择生图模型' }).getByRole('group', { name: '共享显卡' }).getByRole('button').allInnerTexts()).map((x) => x.trim()).join(); await page.keyboard.press('Escape'); return all }
  const place = async (name) => { await placeFlow(page, name); await putImage(ref) }
  const draw = async () => { const n = be.sent('POST', '/_studio/jobs').length; await card.getByRole('button', { name: /开始生成|再画一张/ }).click(); await until(() => be.sent('POST', '/_studio/jobs').length > n); be.go('done'); await card.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 }); return be.sent('POST', '/_studio/jobs').at(-1).body }
  await place('角色三视图'); check('三视图固定横幅', /画幅\s*16:9/.test(await card.innerText()) && !(await card.getByRole('group', { name: '出图比例' }).count())); check('左边的卡没有涂抹按钮，也没有那段说明', !(await ref.getByText('涂抹').count()) && !/智能编辑|写的句子/.test(await ref.innerText()), await ref.innerText()); await shot('turnaround')
  let sent = await draw(); check('三视图按横幅图生图', sent.styleId === 'qwen' && sent.mode === 'edit' && sent.outRatio === '16:9' && sent.ratio === '16:9' && sent.references.length === 1 && !sent.prompt.includes('参考图'), JSON.stringify(sent)); await page.waitForTimeout(500); await shot('turnaround-done')
  check('三视图没有拖动对比、存为模板', !(await card.getByText('拖动对比').count()) && !(await card.getByRole('button', { name: '存为模板' }).count())); check('三视图能换的只有会用图的模型', !/Anima|Krea|Z-Image/.test(await options()) && /Klein/.test(await options()), await options())
  await pick('FLUX.2 Klein'); sent = await draw(); check('换模型后仍是同一套工作流', sent.styleId === 'klein' && sent.outRatio === '16:9' && (await card.getByTestId('flow-name').innerText()).trim() === '角色三视图', JSON.stringify(sent))
  await place('移除物体'); { const n = be.sent('POST', '/_studio/jobs').length; await card.getByRole('button', { name: '开始生成' }).click(); check('没写明去掉什么时先提醒', await until(() => page.getByText('先把描述里的「……」换成具体内容').isVisible()) && be.sent('POST', '/_studio/jobs').length === n) } check('改图类才有涂抹', await ref.getByRole('button', { name: '涂抹要改的地方' }).isVisible()); await shot('flow-remove')
  await place('按姿势出图'); check('按姿势时参考图没有强度和涂抹', (await ref.getByText('参考权重').count()) === 0 && (await ref.getByText('涂抹要改的地方').count()) === 0); sent = await draw(); check('姿势请求', sent.mode === 'pose' && sent.references.length === 1, JSON.stringify(sent))
  await place('按线稿出图'); sent = await draw(); check('线稿请求', sent.styleId === 'zimage' && sent.mode === 'line' && sent.references.length === 1, JSON.stringify(sent)); await shot('line')
  await page.waitForTimeout(900); await page.reload(); await page.waitForSelector('[data-node-id]'); check('刷新后还是这套工作流', (await card.getByTestId('flow-name').innerText()).trim() === '按线稿出图')
})

scenario('作为下次编辑', async ({ page, check, shot, be, data }) => {
  await newCanvas(page); await placeFlow(page, '改图'); const card = node(page, 'gen').last(); const first = node(page, 'ref').first(); await putImage(first)
  const doc = () => [...data.canvases.values()].find((c) => c.nodes.some((n) => n.type === 'gen' && n.flow?.name === '改图')); const posts = () => be.sent('POST', '/_studio/jobs')
  const draw = async () => { const n = posts().length; await card.getByRole('button', { name: /开始生成|再画一张/ }).click(); await until(() => posts().length > n); be.go('done'); await card.getByRole('button', { name: '再画一张' }).waitFor({ timeout: 12000 }) }
  await draw(); await card.getByRole('button', { name: '作为下次编辑' }).click(); await settle(page); await page.waitForTimeout(300); await shot('loop')
  check('右边多出一张「输出结果」，成图已经放进去', (await node(page, 'ref').count()) === 2 && await node(page, 'ref').last().getByLabel('参考图名称').inputValue() === '输出结果' && await until(() => node(page, 'ref').last().locator('img').isVisible()))
  const a = await card.boundingBox(); const b = await node(page, 'ref').last().boundingBox(); check('放在卡片右边，不压住别的', b.x >= a.x + a.width, JSON.stringify([a, b]))
  await until(() => doc()?.edges.length === 3); const gen = doc().nodes.find((n) => n.type === 'gen'); const out = doc().nodes.find((n) => n.output); const orig = doc().nodes.find((n) => n.type === 'ref' && !n.output); const has = (x, y) => doc().edges.some((e) => e.from === x && e.to === y)
  check('原来的连线还在，另外接成一圈', has(orig.id, gen.id) && has(gen.id, out.id) && has(out.id, gen.id), JSON.stringify(doc().edges)); check('没 @ 之前不算用上', await card.getByRole('button', { name: '在描述里 @输出结果' }).isVisible())
  await draw(); check('没 @ 时只送原来那张', posts().at(-1).body.references.length === 1 && posts().at(-1).body.references[0].assetId === orig.image.assetId, JSON.stringify(posts().at(-1).body.references))
  const newest = () => data.works[0].url; check('重画后输出结果跟着换成新的', await until(() => doc().nodes.find((n) => n.output).image.url === newest()), JSON.stringify([doc().nodes.find((n) => n.output).image, newest()]))
  await card.getByRole('button', { name: '在描述里 @输出结果' }).click(); await draw(); const two = posts().at(-1).body; check('@ 到以后两张一起送，描述里叫图1、图2', two.references.length === 2 && /图1/.test(two.prompt) && /图2/.test(two.prompt), JSON.stringify(two))
  await card.getByRole('button', { name: '作为下次编辑' }).click(); await page.waitForTimeout(400); check('再点一次不会重复加卡', (await node(page, 'ref').count()) === 2 && doc().edges.length === 3)
})

scenario('旧画布', async ({ page, check }) => {
  await page.reload()
  await page.waitForSelector('[data-node-id]')
  check('旧参考图仍显示参考权重', await page.getByText('参考权重').isVisible())
  check('旧生图卡没有被改成改图', (await page.getByRole('group', { name: '改图预设' }).count()) === 0)
})

scenario('撤销不误删', async ({ page, check, be }) => {
  await newCanvas(page); await placeFlow(page, '改图'); const card = node(page, 'gen').last(); await putImage(node(page, 'ref').first()); await card.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1); be.go('done')
  await card.getByRole('button', { name: '作为下次编辑' }).click({ timeout: 12000 }); await page.getByRole('button', { name: '文本/分镜' }).click(); const texts = await node(page, 'text').count()
  await page.getByText(/已接成「输出结果」/).locator('..').getByRole('button', { name: '撤销' }).click(); check('撤销只去掉输出结果卡和它的连线', (await node(page, 'ref').count()) === 1 && (await edges(page)) === 1); check('撤销后后来加的文本卡还在', (await node(page, 'text').count()) === texts)
})

scenario('蒙版', async ({ page, check, shot, data, ready }) => {
  const ref = page.locator('[data-node-type="ref"]').first()
  await ref.getByRole('button', { name: '涂抹要改的地方' }).click()
  check('蒙版工具都在', await page.getByRole('dialog', { name: '涂抹要改的地方' }).getByRole('button', { name: '画笔' }).isVisible())
  const canvas = page.locator('canvas').last()
  const box = await canvas.boundingBox()
  await page.mouse.move(box.x + 40, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 90, box.y + 70, { steps: 4 })
  await page.mouse.up()
  await shot('mask-editor')
  await page.getByRole('dialog', { name: '涂抹要改的地方' }).getByRole('button', { name: '放大' }).click()
  await page.getByRole('button', { name: '完成' }).click()
  check('涂抹后可以关掉', (await page.getByRole('dialog', { name: '涂抹要改的地方' }).count()) === 0)
  check('蒙版已经保存', await ref.getByRole('button', { name: '已保存涂抹，点此修改' }).isVisible())
  await page.waitForTimeout(1200)
  const stored = () => data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask
  const painted = await maskPixels(page, stored())
  for (const refresh of [false, true]) {
    if (refresh) { await page.reload(); await ready() }
    await openMask(page)
    await page.getByRole('button', { name: '完成', exact: true }).click(); await page.waitForTimeout(1200)
    check(`新画笔迹${refresh ? '刷新后' : '保存后'}重开保存像素不变`, await maskPixels(page, stored()) === painted)
  }
  check('蒙版单独存，画布里只留地址', stored().startsWith('/_studio/assets/') && JSON.stringify(data.canvases.get('friend01-c1')).length < 6000, stored().slice(0, 60))
}, { setup: (be) => toEdit(be) })

const savedMask = (empty = false) => 'data:image/png;base64,' + png(600, 450, 0, (x, y) => !empty && x < 160 && y < 140 ? 255 : 0).toString('base64')
const maskSetup = (be, empty = false) => {
  const doc = be.users.friend01.data.canvases.get('friend01-c1')
  Object.assign(doc.nodes.find((n) => n.type === 'ref'), { mask: savedMask(empty), feather: 19 })
  toEdit(be)
}
const maskPixels = (page, src) => page.evaluate(async (src) => {
  const img = new Image(); img.src = src; await img.decode()
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
  const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0)
  return Array.from(ctx.getImageData(0, 0, c.width, c.height).data).filter((_, i) => i % 4 === 0).join(',')
}, src)
const maskDialog = (page) => page.getByRole('dialog', { name: '涂抹要改的地方' })
/** 涂抹只在连着改图卡时才有 */
const toEdit = (be) => Object.assign(be.users.friend01.data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'gen'), { styleId: 'qwen', mode: 'edit', prompt: '@江南石桥 只改衣服颜色' })
const openMask = async (page) => {
  await node(page, 'ref').first().getByRole('button', { name: /涂抹/ }).click()
  await until(() => maskDialog(page).locator('canvas').evaluate((c) => c.width === 600 && c.height === 450))
}
scenario('蒙版窗口不影响画布', async ({ page, check, data }) => {
  const place = () => { const n = data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref'); return `${n.x},${n.y}` }
  const before = place()
  await openMask(page)
  const c = maskDialog(page).locator('canvas')
  const box = await c.boundingBox()
  check('矮窗口里原图不变形', Math.abs(box.width / box.height - 600 / 450) < 0.02, `${box.width}x${box.height}`)
  await page.mouse.move(box.x + 40, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 140, box.y + 110, { steps: 6 })
  await page.mouse.up()
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await until(() => data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask)
  await page.waitForTimeout(1200)
  check('涂抹时卡片不跟着移动', place() === before, `${before} -> ${place()}`)
}, { height: 600, setup: (be) => toEdit(be) })
scenario('蒙版快速涂抹', async ({ page, check, data }) => {
  await openMask(page)
  const box = await maskDialog(page).locator('canvas').boundingBox()
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y]
  await page.mouse.move(...at(.2, .5)); await page.mouse.down(); await page.mouse.move(...at(.8, .5)); await page.mouse.up()
  // 抬笔后另起一笔，两笔之间不能连线
  await page.mouse.move(...at(.2, .9)); await page.mouse.down(); await page.mouse.up()
  await page.getByRole('button', { name: '完成', exact: true }).click()
  const ref = () => data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref')
  await until(() => ref().mask)
  const px = (await maskPixels(page, ref().mask)).split(',').map(Number)
  const value = (x, y) => px[Math.round(450 * y) * 600 + Math.round(600 * x)]
  check('一下划过去笔迹是连续的', [.2, .3, .4, .5, .6, .7, .8].every((x) => value(x, .5) === 255), [.2, .3, .4, .5, .6, .7, .8].map((x) => value(x, .5)).join())
  check('两笔之间不会连上', value(.2, .9) === 255 && value(.5, .7) === 0)
}, { setup: (be) => toEdit(be) })
scenario('蒙版还原', async ({ page, check, data, ready }) => {
  const stored = () => data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref')
  const expected = await maskPixels(page, stored().mask)
  for (const refresh of [false, true]) {
    if (refresh) { await page.reload(); await ready() }
    await openMask(page)
    check(`${refresh ? '刷新' : '保存'}后重开羽化还原`, await page.getByLabel('边缘羽化').inputValue() === '19')
    const c = maskDialog(page).locator('canvas')
    const before = await c.evaluate((c) => c.toDataURL())
    const box = await c.boundingBox()
    await page.mouse.click(box.x + box.width * .7, box.y + box.height * .7)
    check('还原后可以继续画', await c.evaluate((c) => c.toDataURL()) !== before)
    await maskDialog(page).getByRole('button', { name: '撤销', exact: true }).click()
    check('撤销恢复还原时像素', await c.evaluate((c) => c.toDataURL()) === before)
    await maskDialog(page).getByRole('button', { name: '橡皮擦', exact: true }).click()
    await page.mouse.click(box.x + box.width * .1, box.y + box.height * .1)
    check('还原后可以擦除', await c.evaluate((c) => c.toDataURL()) !== before)
    await maskDialog(page).getByRole('button', { name: '撤销', exact: true }).click()
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await page.waitForTimeout(1200)
    check(`${refresh ? '刷新' : '保存'}后重开直接保存像素不变`, await maskPixels(page, stored().mask) === expected)
  }
}, { setup: maskSetup })
for (const drop of [false, true]) scenario(drop ? '蒙版拖放换图' : '蒙版换图', async ({ page, check, data }) => {
  const stored = () => data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref')
  const before = structuredClone(stored())
  if (drop) {
    const transfer = await page.evaluateHandle((bytes) => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(bytes)], 'new.png', { type: 'image/png' })); return d }, [...PNG])
    await node(page, 'ref').first().locator('input[type=file]').dispatchEvent('drop', { dataTransfer: transfer }); await transfer.dispose()
  } else await node(page, 'ref').first().locator('input[type=file]').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: PNG })
  await until(() => stored().image.url !== before.image.url)
  check('换图同时清掉蒙版和羽化', !stored().mask && !stored().feather)
  await page.getByRole('button', { name: '撤销', exact: true }).last().click()
  await until(() => stored().image.url === before.image.url)
  check('一次撤销恢复旧图旧蒙版羽化', stored().image.url === before.image.url && stored().feather === 19 && await maskPixels(page, stored().mask) === await maskPixels(page, before.mask))
}, { setup: maskSetup })
scenario('蒙版空选区', async ({ page, check, data }) => {
  await openMask(page); await page.getByRole('button', { name: '完成', exact: true }).click()
  check('首次空保存提示且不写入', await page.getByText('请先涂抹要改的地方').isVisible() && await maskDialog(page).count() === 1)
  check('没有保存空蒙版', !data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask)
}, { setup: (be) => toEdit(be) })
scenario('蒙版清空', async ({ page, check, data }) => {
  await openMask(page); await maskDialog(page).getByRole('button', { name: '清空', exact: true }).click(); await page.getByRole('button', { name: '完成', exact: true }).click()
  check('清空提示将编辑整张图', await page.getByText('已移除涂抹，接下来会编辑整张图').isVisible())
  await page.waitForTimeout(1200)
  check('清空移除蒙版并恢复按钮', !data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask && await node(page, 'ref').first().getByRole('button', { name: '涂抹要改的地方', exact: true }).isVisible())
}, { setup: maskSetup })
const editSetup = (be, empty = false) => {
  maskSetup(be, empty)
  Object.assign(be.users.friend01.data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'gen'), { styleId: 'moss', mode: 'edit', prompt: '@江南石桥 只改衣服颜色' })
}
scenario('蒙版历史全黑', async ({ page, check, be }) => {
  await node(page, 'gen').getByRole('button', { name: '开始生成', exact: true }).click()
  await page.waitForTimeout(1000)
  check('历史全黑提示用户', await page.getByText(/蒙版没有选区/).isVisible())
  check('历史全黑不发生成请求', be.sent('POST', '/_studio/jobs').length === 0)
}, { setup: (be) => editSetup(be, true) })
for (const local of [false, true]) scenario(local ? '蒙版本地首次上传' : '蒙版首次上传', async ({ page, check, be, data }) => {
  await node(page, 'gen').getByRole('button', { name: '开始生成', exact: true }).click()
  await until(() => be.sent('POST', '/_studio/jobs').length > 0)
  const body = be.sent('POST', '/_studio/jobs').at(-1)?.body
  check('提交带蒙版和整数羽化', !!body?.maskAssetId && body.feather === 19)
  await page.waitForTimeout(1200)
  const ref = data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref')
  check('同图首次上传保留蒙版像素', !!ref.image.assetId && ref.feather === 19 && await maskPixels(page, ref.mask) === await maskPixels(page, savedMask()))
  check('蒙版上传像素不变', await maskPixels(page, be.sent('POST', '/_studio/assets').at(-1).body.dataUrl) === await maskPixels(page, savedMask()))
}, { setup: (be) => {
  editSetup(be)
  const ref = be.users.friend01.data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref')
  if (local) ref.image = { kind: 'upload', dataUrl: 'data:image/png;base64,' + png(600, 450, 9).toString('base64'), width: 600, height: 450 }
  else delete ref.image.assetId
} })
scenario('蒙版服务拒绝', async ({ page, check }) => {
  await node(page, 'gen').getByRole('button', { name: '开始生成', exact: true }).click()
  check('400 中文原因显示在界面', await until(() => page.getByText('蒙版尺寸与原图不一致').isVisible()))
}, { setup: (be) => { editSetup(be); be.fail['POST /_studio/jobs'] = { status: 400, message: '蒙版尺寸与原图不一致' } } })

scenario('蒙版阈值', async ({ page, check, data }) => {
  await openMask(page)
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await page.waitForTimeout(1200)
  const actual = data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask
  const expected = 'data:image/png;base64,' + png(600, 450, 0, (x) => [0, 255, 255, 0, 255, 0][Math.floor(x / 100)]).toString('base64')
  check('不透明导出格式的亮度阈值及 127/128 边界正确', await maskPixels(page, actual) === await maskPixels(page, expected))
}, { setup: (be) => {
  maskSetup(be)
  const values = [[0, 0, 0, 255], [255, 255, 255, 255], [180, 180, 180, 255], [127, 127, 127, 255], [128, 128, 128, 255], [0, 0, 0, 255]]
  be.users.friend01.data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask = 'data:image/png;base64,' + png(600, 450, 0, (x) => values[Math.floor(x / 100)]).toString('base64')
} })
scenario('蒙版尺寸不符', async ({ page, check, data }) => {
  await openMask(page)
  const canvas = maskDialog(page).locator('canvas'); const box = await canvas.boundingBox()
  await page.mouse.click(box.x + box.width * .8, box.y + box.height * .8)
  await page.getByRole('button', { name: '完成', exact: true }).click(); await page.waitForTimeout(1200)
  const pixels = (await maskPixels(page, data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask)).split(',').map(Number)
  check('尺寸不符按空白重新画，没有旧选区', pixels.slice(0, 600 * 100).every((v) => v === 0) && pixels.some((v) => v === 255))
}, { setup: (be) => { maskSetup(be); be.users.friend01.data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask = 'data:image/png;base64,' + png(30, 20, 0, () => 255).toString('base64') } })
scenario('蒙版慢载入', async ({ page, check, data }) => {
  let release; const gate = new Promise((ok) => { release = ok })
  await page.route('**/_studio/mask-delay', async (route) => { await gate; await route.fulfill({ contentType: 'image/png', body: png(600, 450, 0, (x, y) => x < 160 && y < 140 ? 255 : 0) }) })
  await node(page, 'ref').getByRole('button', { name: /涂抹/ }).click()
  check('蒙版载入前禁止保存', await page.getByRole('button', { name: '完成', exact: true }).isDisabled())
  await page.getByRole('button', { name: '取消', exact: true }).click(); release(); await page.waitForTimeout(400)
  check('关闭后迟到载入不改旧蒙版', data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask === '/_studio/mask-delay')
  await openMask(page)
  await page.getByRole('button', { name: '完成', exact: true }).click(); await page.waitForTimeout(1200)
  check('再次打开载入后像素正确', await maskPixels(page, data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask) === await maskPixels(page, savedMask()))
}, { setup: (be) => { maskSetup(be); be.users.friend01.data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask = '/_studio/mask-delay' } })
for (const kind of ['图片', '蒙版']) scenario(`蒙版${kind}失败`, async ({ page, check, data }) => {
  const before = data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask
  await page.route('**/_studio/mask-broken', (route) => route.fulfill({ contentType: 'image/png', body: 'bad image' }))
  await node(page, 'ref').getByRole('button', { name: /涂抹/ }).click()
  check(`${kind}失败提示`, await until(() => maskDialog(page).getByRole('alert').getByText(`${kind}没有载入，请关闭后重试`).isVisible()))
  check(`${kind}失败禁止保存`, await page.getByRole('button', { name: '完成', exact: true }).isDisabled())
  await page.waitForTimeout(1200)
  check(`${kind}失败保留原蒙版`, data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask === before)
}, { setup: (be) => { maskSetup(be); const ref = be.users.friend01.data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref'); if (kind === '图片') ref.image.url = '/_studio/mask-broken'; else ref.mask = '/_studio/mask-broken' } })

scenario('蒙版无WebGL', async ({ page, check, be, data, ready }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) { return type === 'webgl2' || type === 'webgl' ? null : get.call(this, type, ...args) }
  })
  await page.reload(); await ready(); await openMask(page)
  check('禁用 WebGL 仍可还原和保存', await page.getByRole('button', { name: '完成', exact: true }).isEnabled())
  await page.getByRole('button', { name: '完成', exact: true }).click(); await page.waitForTimeout(1200)
  check('禁用 WebGL 还原像素不变', await maskPixels(page, data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').mask) === await maskPixels(page, savedMask()))
  await node(page, 'gen').getByRole('button', { name: '开始生成', exact: true }).click()
  check('禁用 WebGL 仍能提交蒙版', await until(() => !!be.sent('POST', '/_studio/jobs').at(-1)?.body.maskAssetId))
}, { setup: editSetup })
scenario('蒙版普通换图提示', async ({ page, check, data }) => {
  const old = data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').image.url
  await node(page, 'ref').locator('input[type=file]').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: PNG })
  check('普通换图完成', await until(() => data.canvases.get('friend01-c1').nodes.find((n) => n.type === 'ref').image.url !== old))
  check('没有蒙版时不新增换图提示', await page.getByText('已换图', { exact: true }).count() === 0)
})

// ---- 第 9 批 ----
scenario('工作流是一个整体', async ({ page, check, shot, data }) => {
  await newCanvas(page); await placeFlow(page, '原创角色到三视图'); const tags = page.locator('[data-edge-tag]'); const names = async () => (await tags.allInnerTexts()).map((x) => x.trim()).filter(Boolean); await shot('flow-chain')
  check('连线上写着工作流的名字', (await edges(page)) === 2 && (await names()).join() === '原创角色到三视图,原创角色到三视图', (await names()).join()); check('有一个框把它们圈在一起', (await page.locator('[data-group]').count()) === 1)
  const pos = () => page.locator('[data-node-id]').evaluateAll((els) => els.map((e) => e.style.transform.match(/-?[\d.]+(?=px)/g).map(Number))); const p0 = await pos(); const g = await node(page, 'ref').first().boundingBox()
  await page.mouse.move(g.x + g.width / 2, g.y + 4); await page.mouse.down(); await page.mouse.move(g.x + g.width / 2 + 40, g.y + 54, { steps: 5 }); await page.mouse.up(); const p1 = await pos(); const moved = p1.map((p, i) => p.map((v, k) => Math.round(v - p0[i][k])).join()); check('拖一张，整套一起动', moved.every((m) => m === moved[0]) && moved[0] !== '0,0', moved.join(' '))
  // 后来加的卡不写名字，也不算在这一套里
  await page.getByRole('button', { name: '文字生图' }).click(); await settle(page); await node(page, 'gen').nth(1).locator('[data-port="out"]').click(); await page.keyboard.press('Escape'); await page.getByRole('button', { name: '文本/分镜' }).click(); await settle(page); await node(page, 'text').last().locator('[data-port="out"]').click(); await node(page, 'gen').last().locator('[data-port="in"]').click(); check('后来连的线不写工作流名', (await edges(page)) === 3 && (await names()).length === 2, (await names()).join())
  // 给连线起名、改名、清掉
  await settle(page); const plain = tags.last(); const at = await page.locator('[data-edge]').last().locator('path').first().evaluate((p) => { const q = p.getPointAtLength(p.getTotalLength() / 2).matrixTransform(p.getScreenCTM()); return { x: q.x, y: q.y } }); await page.mouse.move(at.x, at.y); await plain.getByRole('button', { name: '给连线起名' }).click(); await page.getByLabel('连线名称').fill('台词'); await page.keyboard.press('Enter'); check('连线能起名', (await names()).includes('台词')); await shot('edge-named')
  await tags.first().getByRole('button', { name: /点一下改名/ }).click(); await page.getByLabel('连线名称').fill('先画角色'); await page.keyboard.press('Enter'); check('工作流的连线也能改名', (await names()).includes('先画角色')); await tags.first().getByRole('button', { name: /点一下改名/ }).click(); await page.getByLabel('连线名称').fill('不要这个'); await page.keyboard.press('Escape'); check('Esc 不改', (await names()).includes('先画角色') && !(await names()).includes('不要这个'))
  check('连线名存到服务器', await until(() => [...data.canvases.values()].some((c) => c.edges.some((e) => e.label === '台词') && c.edges.some((e) => e.label === '先画角色')))); await page.reload(); await page.waitForSelector('[data-node-id]'); check('刷新后名字还在', await until(async () => (await names()).includes('台词')))
  // 拆开
  await node(page, 'ref').first().click({ position: { x: 150, y: 6 } }); await node(page, 'ref').first().getByRole('button', { name: '拆开这套工作流' }).click(); check('可以拆开', await until(async () => !(await page.locator('[data-group]').count()))); await page.getByText(/^已拆开/).locator('..').getByRole('button', { name: '撤销' }).click(); check('拆开能撤销', await until(async () => (await page.locator('[data-group]').count()) === 1))
  const n = await page.locator('[data-node-id]').count(); await node(page, 'ref').first().click({ position: { x: 150, y: 6 } }); await page.keyboard.press('Delete'); check('删除时整套一起删', (await page.locator('[data-node-id]').count()) === n - 3)
})

scenario('画的时候锁住卡片', async ({ page, check, shot, be, data }) => {
  await newCanvas(page); await placeFlow(page, '角色三视图'); const card = node(page, 'gen').last(); await putImage(node(page, 'ref').first()); await card.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1)
  const open = () => card.evaluate((el) => [...el.querySelectorAll('button,input,select,[contenteditable="true"]')].filter((e) => !e.matches(':disabled') && !e.closest('[aria-disabled=true]') && !e.dataset.port ).map((e) => e.innerText || e.getAttribute('aria-label')))
  check('只剩取消能点', await until(async () => { const x = await open(); return x.length === 1 && /^取消/.test(x[0].trim()) }), JSON.stringify(await open())); await shot('locked')
  await node(page, 'ref').first().click({ position: { x: 150, y: 6 } }); await page.keyboard.press('Delete'); check('正在画的不能删', await page.getByText('这张卡正在画，先取消再删').isVisible() && (await node(page, 'gen').count()) === 1)
  be.go('running'); check('开始画以后也能取消', await until(() => card.getByRole('button', { name: /^取消，已画到/ }).isVisible(), 9000)); await card.getByRole('button', { name: /^取消，已画到/ }).click(); check('取消后恢复原样', await until(() => card.getByRole('button', { name: '开始生成' }).isVisible()) && data.jobs[0].status === 'cancelled' && await page.getByText('已取消', { exact: true }).isVisible())
})

scenario('图片菜单', async ({ page, check, shot, be, data }) => {
  const g = node(page, 'gen').first(); await g.getByRole('button', { name: '开始生成' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 1); check('画的时候是小人，没有占位图', await g.locator('svg.mascot-busy, .mascot-busy').first().isVisible() && !(await g.locator('img').count())); await shot('mascot-busy'); be.go('done'); const pic = g.getByAltText('自然人像作品'); await pic.waitFor({ timeout: 15000 }); await page.waitForTimeout(500)
  check('图上没有放大按钮', !(await g.getByRole('button', { name: /放大/ }).count())); const menu = page.getByRole('menu', { name: '图片' }); await pic.click(); check('点图片出菜单', await menu.isVisible()); check('四项都在', /预览图片[\s\S]*下载图片[\s\S]*等比放大[\s\S]*查看图片信息/.test(await menu.innerText()), await menu.innerText()); await shot('image-menu')
  await page.keyboard.press('Escape'); check('Esc 关掉菜单', !(await menu.count())); await pic.click()
  for (const [name, ext, head] of [['PNG', 'png', '89504e47'], ['JPG', 'jpg', 'ffd8ff'], ['WebP', 'webp', '52494646']]) { if (!(await menu.count())) await pic.click(); const [dl] = await Promise.all([page.waitForEvent('download'), menu.getByRole('button', { name: `下载 ${name}` }).click()]); const bytes = fs.readFileSync(await dl.path()); check(`下载成 ${name}`, dl.suggestedFilename().endsWith(`.${ext}`) && bytes.toString('hex').startsWith(head), `${dl.suggestedFilename()} ${bytes.subarray(0, 6).toString('hex')}`) }
  await g.getByRole('button', { name: '下载图片', exact: true }).click(); const box = page.getByRole('dialog', { name: '选择图片格式' }); check('下面的下载也能选格式', /PNG[\s\S]*JPG[\s\S]*WebP/.test(await box.innerText())); await shot('save-menu'); await page.keyboard.press('Escape')
  await pic.click(); await menu.getByRole('button', { name: '查看图片信息' }).click(); const info = page.getByTestId('image-info'); check('图片信息有分辨率、大小和格式', await until(async () => /450 × 600 像素/.test(await info.innerText()) && /KB/.test(await info.innerText()) && /PNG/.test(await info.innerText())), await info.innerText()); await page.waitForTimeout(300); await shot('image-info'); await page.keyboard.press('Escape')
  await pic.click(); await menu.getByRole('button', { name: '预览图片' }).click(); check('能看大图', await page.getByRole('dialog').locator('img').isVisible()); await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'detached' })
  const src = await pic.getAttribute('src'); await pic.click(); await menu.getByRole('button', { name: '等比放大' }).click(); await settle(page); const up = node(page, 'gen').nth(1); check('点完菜单就收起', !(await menu.count())); check('右边接出一张放大卡，原来的卡不变', (await up.getByTestId('flow-name').innerText()).trim() === '高清放大' && (await pic.getAttribute('src')) === src && (await edges(page)) === 3); const [a, b] = [await g.boundingBox(), await up.boundingBox()]; check('放大卡在右边', b.x > a.x + a.width - 2); await shot('upscale-card')
  await up.getByRole('button', { name: '开始放大' }).click(); await until(() => be.sent('POST', '/_studio/jobs').length === 2); const body = be.sent('POST', '/_studio/jobs')[1].body; check('放大的是这张原图', body.mode === 'upscale' && body.references[0].url === data.works[0].url, JSON.stringify(body)); be.go('done'); check('结果留在放大卡里', await until(() => up.getByAltText('高清放大作品').isVisible(), 15000) && !(await g.getByAltText('高清放大作品').count()))
  await node(page, 'ref').first().locator('img').click(); check('参考图也有菜单', await menu.isVisible())
})

scenario('多个编辑节点接起来', async ({ page, check, shot, be, data }) => {
  // 参考图 → 换画风 → 改图 → 放大，每一步都用上一步的图
  await newCanvas(page); await placeFlow(page, '换画风'); be.slow['POST /_studio/assets'] = 1500; await node(page, 'ref').first().locator('input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png(640, 480, 3) }); await node(page, 'gen').first().getByRole('button', { name: '开始生成' }).click(); check('图还在上传时说清楚', await page.getByText('的图片还在上传，传好再点开始').isVisible() && !be.sent('POST', '/_studio/jobs').length); await node(page, 'ref').first().getByRole('button', { name: '换图' }).waitFor(); await node(page, 'ref').first().locator('img').waitFor(); delete be.slow['POST /_studio/assets']; const posts = () => be.sent('POST', '/_studio/jobs'); const flow = (name) => page.locator('[data-node-type="gen"]').filter({ has: page.getByTestId('flow-name').getByText(name, { exact: true }) })
  const draw = async (card, name = /开始生成|再画一张/) => { const n = posts().length; await card.getByRole('button', { name }).click(); await until(() => posts().length > n); be.go('done'); await card.getByRole('button', { name: /再画一张|再做一次/ }).waitFor({ timeout: 15000 }); return posts().at(-1).body }
  const one = await draw(flow('换画风')); check('第一步是图生图', one.mode === 'edit' && one.references.length === 1); await flow('换画风').getByRole('button', { name: '作为下次编辑' }).click(); await settle(page); const first = data.works[0].url
  // 第二张编辑卡接着输出结果
  await page.getByRole('button', { name: '文字生图' }).click(); await settle(page); await page.getByLabel('适应画布').click(); await settle(page); const mid = node(page, 'gen').nth(1); await mid.getByRole('group', { name: '作画方式' }).getByRole('button', { name: '改图', exact: true }).click(); await node(page, 'ref').nth(1).locator('[data-port="out"]').click(); await mid.locator('[data-port="in"]').click(); await mid.getByRole('button', { name: '在描述里 @输出结果' }).click(); await typeIn(page, mid, '只把衣服的颜色改成蓝色')
  const before2 = be.sent('POST', '/_studio/assets').length; const two = await draw(mid); check('接着改不用把成图下载再传一遍', be.sent('POST', '/_studio/assets').length === before2 && two.references[0].url === first, JSON.stringify(two.references)); check('第二步改的是第一步的成图', two.references.length === 1 && (two.references[0].url === first || !!two.references[0].assetId) && two.mode === 'edit', JSON.stringify(two)); const second = data.works[0].url
  await mid.locator('img[alt$="作品"]').first().click(); await page.getByRole('menu', { name: '图片' }).getByRole('button', { name: '等比放大' }).click(); await settle(page); await page.getByLabel('适应画布').click(); await settle(page); const three = await draw(flow('高清放大'), '开始放大'); check('第三步放大第二步的成图', three.references[0].url === second, JSON.stringify([three.references, second])); await shot('chain')
  const again = await draw(flow('换画风')); check('回头重画第一步', !!again); const fresh = data.works[0].url; const redo = await draw(mid); check('后面自动换成新图', redo.references[0].url === fresh || (!!redo.references[0].assetId && redo.references[0].assetId !== two.references[0].assetId), JSON.stringify([redo.references, two.references, fresh]))
  await page.getByRole('button', { name: /^整理/ }).click(); await page.waitForTimeout(700); await settle(page); await page.getByLabel('适应画布').click(); await settle(page); const seen = await page.evaluate(() => { const l = document.querySelector('aside')?.getBoundingClientRect().right ?? 0; const r = [...document.querySelectorAll('aside')].at(-1)?.getBoundingClientRect().left ?? innerWidth; return { l, r, out: [...document.querySelectorAll('[data-node-id]')].filter((e) => { const b = e.getBoundingClientRect(); return b.left < l - 1 || b.right > r + 1 || b.top < 0 || b.bottom > innerHeight }).length } }); check('多步流程能整条看全', seen.r > seen.l && !seen.out, JSON.stringify(seen)); await shot('chain-tidy')
  const hidden = await page.evaluate(() => { const boxes = [...document.querySelectorAll('[data-node-id]')].map((e) => ({ id: e.dataset.nodeId, r: e.getBoundingClientRect() })); let bad = 0; for (const g of document.querySelectorAll('[data-edge]')) { const p = g.querySelector('path'); const n = p.getTotalLength(); const m = p.getScreenCTM(); for (let i = 6; i < n - 6; i += 6) { const q = p.getPointAtLength(i).matrixTransform(m); if (boxes.some(({ r }) => q.x > r.left + 4 && q.x < r.right - 4 && q.y > r.top + 4 && q.y < r.bottom - 4)) { bad++; break } } } const over = boxes.some((a, i) => boxes.some((b, j) => i < j && a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom)); return { bad, over } }); check('整理后卡片不重叠，连线没被挡住', !hidden.bad && !hidden.over, JSON.stringify(hidden))
})

scenario('润色能撤回', async ({ page, check, shot, be }) => {
  const g = node(page, 'gen').first(); const box = g.getByLabel('画面描述'); const before = await promptOf(box); await g.getByRole('button', { name: 'AI 润色' }).click(); check('润色后换成新的描述', await until(async () => (await promptOf(box)).includes('柔光')), await promptOf(box)); const sent = be.sent('POST', '/_studio/polish')[0].body; check('参考图用记号带过去；模型不会看图就不带图', /〔图1〕/.test(sent.text) && !sent.text.includes('@') && sent.images.length === 0 && !!sent.task, JSON.stringify(sent)); check('润色后 @参考图 还在', (await promptOf(box)).includes('@江南石桥') && await box.locator('[data-ref]').count() === 1); await shot('polished')
  await g.getByRole('button', { name: '撤回润色' }).click(); check('撤回后一字不差', (await promptOf(box)) === before, await promptOf(box)); check('撤回后按钮收起', !(await g.getByRole('button', { name: '撤回润色' }).count())); await page.getByRole('button', { name: '恢复润色' }).click(); check('还能再恢复', (await promptOf(box)).includes('柔光')); await g.getByRole('button', { name: '撤回润色' }).click()
  await g.getByRole('button', { name: 'AI 润色' }).click(); await until(async () => (await promptOf(box)).includes('柔光')); await typeIn(page, g, '自己又写了一句'); check('自己接着改过也能撤回', await g.getByRole('button', { name: '撤回润色' }).isVisible())
})

scenario('助手动手搭画布', async ({ page, check, shot, be, data }) => {
  await newCanvas(page); await page.getByRole('tab', { name: /AI 助手|助手/ }).first().click(); const input = page.getByLabel('对 AI 助手说'); const ids = () => JSON.parse(be.lastRead)
  const last = (body) => body.turns.at(-1)?.results.map((r) => r.output) ?? []
  be.agent = (body) => { const n = body.turns.length
    if (n === 0) return { text: '我先看看有哪些工作流。', calls: [{ name: 'search_library', args: { query: '三视图' } }, { name: 'read_canvas', args: {} }] }
    if (n === 1) { be.lastRead = last(body)[0]; return { calls: [{ name: 'place_item', args: { id: 'turnaround' } }, { name: 'add_card', args: { type: 'text', text: '银发少女，海军蓝长外套' } }] } }
    if (n === 2) { be.placed = last(body); return { calls: [{ name: 'delete_cards', args: { ids: ['没有这张'] } }, { name: '不存在的工具', args: {} }, { name: 'add_card', args: null }] } }
    be.errors = last(body); return { text: '搭好了：放了角色三视图，还写了一张文字卡。' } }
  await input.fill('帮我搭一个画三视图的'); await page.keyboard.press('Enter'); check('真的放了工作流和文字卡', await until(async () => (await node(page, 'gen').count()) === 1 && (await node(page, 'ref').count()) === 1 && (await node(page, 'text').count()) === 1, 9000)); check('回复写明做了什么', await until(() => page.getByText('搭好了：放了角色三视图').isVisible())); check('列出每一步', await page.getByTestId('agent-steps').isVisible()); await page.waitForTimeout(500); await shot('agent')
  check('搜索结果里有三视图', /turnaround/.test(ids() && be.lastRead), be.lastRead?.slice(0, 300)); check('结果带回卡片编号', be.placed?.length === 2 && be.placed.every((x) => /id/.test(x)), JSON.stringify(be.placed)?.slice(0, 300)); check('做不到的会告诉模型原因，不中断', be.errors?.length === 3, JSON.stringify(be.errors)?.slice(0, 400)); const first = be.sent('POST', '/_studio/agent')[0].body; check('工具说明随请求给出', first.tools.length >= 8 && first.tools.every((x) => x.name && x.description && x.parameters)); check('不会自己开画', !be.sent('POST', '/_studio/jobs').length)
  await page.getByRole('button', { name: '撤销这些改动' }).click(); check('一次撤销全部改动', await until(async () => (await page.locator('[data-node-id]').count()) === 0)); void data
})

scenario('撤销助手只退它动过的', async ({ page, check, be }) => {
  const box = node(page, 'gen').first().getByLabel('画面描述'); const before = await promptOf(box); const memo = node(page, 'text').first().getByLabel('文本内容'); let go; const wait = new Promise((ok) => { go = ok })
  be.agent = async (body) => { if (body.turns.length) { await wait; return { text: '改好了。' } } const c = JSON.parse(body.messages.at(-1).text.split('[当前画布]')[1]); const gen = c.cards.find((x) => x.type === 'gen'); return { calls: [{ name: 'update_card', args: { id: gen.id, prompt: '夜里的石板桥', ratio: '16:9' } }, { name: 'add_card', args: { type: 'upscale' } }] } }
  await page.getByRole('tab', { name: /AI 助手|助手/ }).first().click(); await page.getByLabel('对 AI 助手说').fill('改成夜景'); await page.keyboard.press('Enter'); check('描述改好、放大卡放好', await until(async () => (await promptOf(box)) === '夜里的石板桥' && (await node(page, 'gen').count()) === 2)); await memo.fill('等的时候我自己写的'); go()
  await page.getByRole('button', { name: '撤销这些改动' }).click(); check('助手改的退回去', await until(async () => (await promptOf(box)) === before && (await node(page, 'gen').count()) === 1), await promptOf(box)); check('自己写的留着', (await memo.inputValue()) === '等的时候我自己写的', await memo.inputValue())
})

scenario('助手等模板时不越界', async ({ page, check, be }) => {
  let go; const hold = () => new Promise((ok) => { go = ok }); let wait = hold(); let asked = 0; await page.route('**/templates/t/*.json', async (r) => { asked++; await wait; await r.continue() })
  const id = await page.evaluate(async () => (await (await fetch('/templates/index.json')).json()).items.find((t) => !t.ref).id); const id2 = await page.evaluate(async () => (await (await fetch('/templates/index.json')).json()).items.filter((t) => !t.ref)[1].id); let want = id
  be.agent = (body) => (body.turns.length ? { text: '放好了。' } : { calls: [{ name: 'place_item', args: { id: want, prompt: '助手写的描述' } }] })
  await page.getByRole('tab', { name: /AI 助手|助手/ }).first().click(); const say = async (t) => { await page.getByLabel('对 AI 助手说').fill(t); await page.keyboard.press('Enter') }
  // 等的时候自己加一张卡片，撤销助手时要留着
  const gens = await node(page, 'gen').count(); const texts = await node(page, 'text').count(); await say('放一个模板'); await until(() => asked === 1); await page.getByRole('button', { name: '文本/分镜' }).click(); await until(async () => (await node(page, 'text').count()) === texts + 1); await node(page, 'text').last().getByLabel('文本内容').fill('我自己加的'); go()
  check('模板放上了', await until(async () => (await node(page, 'gen').count()) === gens + 1)); await page.getByRole('button', { name: '撤销这些改动' }).click(); check('撤销只去掉助手放的', await until(async () => (await node(page, 'gen').count()) === gens) && (await node(page, 'text').count()) === texts + 1 && (await node(page, 'text').last().getByLabel('文本内容').inputValue()) === '我自己加的')
  // 等的时候切到别的画布，那张画布不能动
  wait = hold(); want = id2; await say('再放一个模板'); await until(() => asked === 2); await page.getByRole('button', { name: '角色设定与分镜' }).click(); await page.getByText('电商主图草稿').click(); await until(async () => (await page.getByRole('button', { name: '电商主图草稿' }).count()) > 0); const all = () => page.locator('[data-node-type="gen"] [aria-label="画面描述"]').evaluateAll((e) => e.map((x) => x.textContent).join('|')); const before = await all(); const n = await page.locator('[data-node-id]').count(); go()
  check('切走后就停下', await until(() => page.getByText('画布已经切换，我停在这里了').isVisible())); check('别的画布一点没动', (await all()) === before && (await page.locator('[data-node-id]').count()) === n && !before.includes('助手写的描述'), await all())
})

scenario('高级编辑器传话', async ({ page, ctx, check, shot, be }) => {
  await page.waitForTimeout(300); const view = page.getByTestId('editor'); const cover = page.getByTestId('editor-cover'); const phase = () => view.getAttribute('data-phase'); const inside = page.frameLocator('iframe[title="高级节点编辑器"]'); const tabs = () => inside.locator('#tabs li').allInnerTexts(); const graphs = () => be.sent('POST', '/_studio/admin/editor-graph').map((r) => r.body); const back = page.getByRole('button', { name: '返回画布' })
  const g = node(page, 'gen').first(); await g.click({ position: { x: 150, y: 6 } }); const open = g.getByRole('button', { name: '在高级编辑器里打开' }); check('选中生图卡后能在编辑器里打开', await open.isVisible()); await shot('editor-card'); await open.click()
  check('过渡画面写着进度，画好节点图才撤', await until(() => cover.getByText('正在读取节点清单').isVisible()) && (await phase()) === 'loading'); await shot('editor-step'); check('画好就撤', await until(async () => (await phase()) === 'ready'))
  check('卡片在新标签里打开', await until(async () => (await tabs()).join() === '自然人像 2 个节点'), String(await tabs())); check('描述、比例和参考图都带过去，没有出图', graphs()[0].prompt.includes('雨后的江南石板桥') && graphs()[0].ratio === '3:4' && graphs()[0].references.length === 1 && !!graphs()[0].references[0].assetId && !be.sent('POST', '/_studio/jobs').length, JSON.stringify(graphs()[0]))
  check('配色跟着网站', await until(() => inside.getByText('配色 light').isVisible())); await page.getByLabel('切换到深色').click(); check('切换深浅，编辑器一起换', await until(() => inside.getByText('配色 dark').isVisible()))
  const menu = page.getByRole('dialog', { name: '打开工作流' }); const pick = async (name) => { await page.getByRole('button', { name: '打开工作流' }).click(); await menu.getByRole('button', { name, exact: true }).click() }
  await page.getByRole('button', { name: '打开工作流' }).click(); await page.waitForTimeout(250); await shot('editor-menu'); check('菜单没有被编辑器盖住', await menu.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + 30, r.y + r.height - 20)) })); check('列出画布上的卡片和自带工作流，几步连起来的不列', await menu.getByText('这张画布上的卡片').isVisible() && await menu.getByRole('button', { name: '角色三视图', exact: true }).isVisible() && !(await menu.getByText('原创角色到三视图').count())); await page.keyboard.press('Escape')
  await pick('角色三视图'); check('打开自带工作流', await until(async () => (await tabs()).at(-1) === '角色三视图 2 个节点')); const last = graphs().at(-1); check('按图生图、横幅取节点图，不带 @', last.mode === 'edit' && last.outRatio === '16:9' && !last.prompt.includes('@') && last.references.length === 0, JSON.stringify(last))
  await pick('水墨'); check('打不开时说明原因', await until(() => page.getByText('「水墨」没有打开：缺少节点').isVisible()))
  check('还没画图时没有放回按钮', !(await page.getByRole('button', { name: /张图放到画布/ }).count())); await inside.getByRole('button', { name: '运行' }).click(); const bring = page.getByRole('button', { name: '把 1 张图放到画布' }); check('只算在这里画的成图', await until(() => bring.isVisible())); await shot('editor-result'); const n = await node(page, 'ref').count(); await bring.click(); check('放到画布并切回去', await until(async () => (await node(page, 'ref').count()) === n + 1 && !(await view.isVisible()))); check('就是刚画的那张', (await node(page, 'ref').last().locator('img').getAttribute('src')).startsWith('/_studio/comfy-asset/as2')); await page.waitForTimeout(700); await shot('editor-brought')
  // 别的网页冒充编辑器说话，不理
  await page.evaluate(() => window.postMessage({ source: 'comfy-editor', type: 'images', images: ['x'] }, '*')); await page.waitForTimeout(200); check('别处发来的消息不理', !(await page.getByRole('button', { name: /张图放到画布/ }).count())); check('没有开新窗口', ctx.pages().length === 1)
  // 网关还没换新版
  await page.getByRole('button', { name: '高级节点编辑器' }).click(); be.oldGate = true; await page.getByRole('button', { name: '重新打开编辑器' }).click(); await until(async () => (await phase()) === 'loading'); check('旧版网关也能打开', await until(async () => (await phase()) === 'ready', 9000)); await back.click()
}, { user: 'admin' })

scenario('存不上时自己重试', async ({ page, check, be, data }) => {
  await page.waitForTimeout(900); be.fail['PUT /_studio/canvases'] = { status: 502, message: '网络不稳' }; const n = be.sent('PUT', '/_studio/canvases').length; await node(page, 'text').getByLabel('文本内容').fill('断网时写的字'); check('失败后自己再试', await until(() => be.sent('PUT', '/_studio/canvases').length >= n + 2, 9000), String(be.sent('PUT', '/_studio/canvases').length - n)); be.fail = {}
  check('恢复后自动存上，不用点', await until(() => data.canvases.get('friend01-c1').nodes[0].text === '断网时写的字', 20000)); check('存上后不再留着提示', await until(async () => !(await page.getByText(/改动还没有保存/).count()), 9000))
})

queue.sort((a, b) => (b.name === '生成') - (a.name === '生成'))
await Promise.all(Array.from({ length: LANES }, async () => {
  for (let job; (job = queue.shift()); ) await job.start()
}))

await browser.close()
const bad = results.filter((r) => !r.ok)
for (const r of results) console.log(r.ok ? '通过' : '失败', `[${r.name}]`, r.label, r.ok ? '' : r.detail)
for (const p of new Set(problems)) console.log('控制台问题', p)
console.log(`\n${results.length - bad.length}/${results.length} 项通过，控制台问题 ${problems.length} 个`)
process.exit(bad.length || problems.length ? 1 : 0)
