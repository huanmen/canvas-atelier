/**
 * 只给端到端检查用的假后端：按 API_CONTRACT.md 应答，数据放在内存里，不访问外网，不会打进产物。
 * 每个用例各起一份，互不影响。用例通过 fail / slow / log 制造故障和核对请求。
 */
import fs from 'node:fs'
import http from 'node:http'
import zlib from 'node:zlib'

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out }
/** 渐变色 PNG，颜色由 seed 决定 */
/** 传话用的是网关上那份真脚本，编辑器本身是假的：一秒后才画好，收到节点图就列出来，「运行」会报一张成图 */
const BRIDGE = fs.readFileSync(new URL('./studio-bridge.js', import.meta.url), 'utf8')
const editorPage = (head) => `<!doctype html><meta charset="utf-8"><title>节点编辑器</title>${head}<body style="background:#222;color:#ddd;font:16px sans-serif"><div id="splash-loader">载入中</div><h1>假的节点编辑器</h1><input aria-label="编辑器里的字"><p id="theme"></p><ul id="tabs"></ul><button id="run">运行</button><script>
const on = {}; let palette = 'dark'
window.LiteGraph = { registered_node_types: { KSampler: 1 } }
window.comfyAPI = { app: {} }
setTimeout(() => {
  document.getElementById('splash-loader').remove()
  window.app = { canvas: {}, api: { queuePrompt: async () => ({ prompt_id: 'p1' }), addEventListener: (k, f) => (on[k] = f) },
    extensionManager: { workflow: { activeWorkflow: {} }, setting: { get: () => palette, set: async (k, v) => { palette = v; document.getElementById('theme').textContent = '配色 ' + v } } },
    loadApiJson: async (graph, name) => { if (name === '水墨') throw new Error('缺少节点'); const li = document.createElement('li'); li.textContent = name + ' ' + Object.keys(graph).length + ' 个节点'; document.getElementById('tabs').append(li) } }
}, 1000)
document.getElementById('run').onclick = async () => {
  on.executed({ detail: { prompt_id: '别处画的', output: { images: [{ filename: 'old1.png', type: 'output' }] } } })
  const { prompt_id } = await window.app.api.queuePrompt(0, {})
  on.executed({ detail: { prompt_id, output: { images: [{ filename: 'as2.png', type: 'output' }, { filename: 'tmp.png', type: 'temp' }] } } })
}
</script></body>`

export function png(w, h, seed, pixel) {
  const channels = Array.isArray(pixel?.(0, 0)) ? 4 : 3
  const raw = Buffer.alloc((w * channels + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * (w * channels + 1) + 1 + x * channels
    const value = pixel?.(x, y)
    if (Array.isArray(value)) raw.set(value, i)
    else if (pixel) raw.fill(value, i, i + channels)
    else { raw[i] = (seed * 53 + (x * 90) / w) & 255; raw[i + 1] = (seed * 97 + (y * 90) / h) & 255; raw[i + 2] = (seed * 31 + 80) & 255 }
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = channels === 4 ? 6 : 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const SIZE = { '1:1': [480, 480], '3:4': [450, 600], '4:3': [600, 450], '16:9': [640, 360], '2:3': [400, 600], '3:2': [600, 400], '9:16': [360, 640] }

const model = (id, kind, enabled, extra = {}) => ({ id, label: `公益 ${id}`, kind, enabled, supportsTools: kind === 'chat', supportsImageInput: false, supportsReasoning: kind === 'chat', ...extra })
const QUALITY = (values) => ({ key: 'quality', label: '画质', type: 'select', options: values.map(([value, label]) => ({ value, label })), default: 'auto' })
/** 渠道名故意用真实会出现的名字，用来检查页面没有把它显示出来 */
const publicChannels = () => [
  { id: 'ch_public_chat', scope: 'public', name: 'Xiaok 对话', protocol: 'openai-responses', hasApiKey: true, enabled: true, models: [model('deepseek-v4.1-flash', 'chat', true)] },
  { id: 'ch_public_image_a', scope: 'public', name: 'Xiaok', protocol: 'openai-images', hasApiKey: true, enabled: true, models: [model('gpt-image-2.5', 'image', false), model('gpt-image-2.6-flare', 'image', true, { params: [QUALITY([['auto', '自动'], ['low', '低'], ['high', '高']]), { key: 'n_steps', label: '步数', type: 'number', min: 1, max: 50, default: 20 }] })] },
  { id: 'ch_public_image_b', scope: 'public', name: 'MLGB7', protocol: 'openai-images', hasApiKey: true, enabled: true, models: [model('image-2.6', 'image', true, { parameters: { quality: ['low', 'high', 'standard'], seed: { type: 'integer', min: 0, max: 100 }, prompt_hint: { type: 'text' } } }), model('gpt-image-2.6-flare', 'image', true, { params: [QUALITY([['auto', '自动'], ['high', '高'], ['ultra', '超高']])] })] },
]
const MODELS = {
  alpha: [{ id: 'alpha-chat', supportsTools: true, supportsImageInput: true }, { id: 'alpha-mini' }, { id: 'alpha-draw', kind: 'image' }],
  beta: [{ id: 'beta-chat' }],
}

export async function startBackend(files, mime) {
  let next = 1
  const id = (p) => `${p}${next++}`
  const assets = new Map()
  const cookies = new Map()
  const asset = (buf, type = 'image/png') => { const a = id('as'); assets.set(a, { buf, type }); return { id: a, url: `/_studio/assets/${a}` } }
  const gen = (nid, x, styleId, ratio, prompt, useLinkedText, result) => ({ id: nid, type: 'gen', x, y: 0, styleId, source: 'shared', ratio, prompt, useLinkedText, result, jobId: result?.jobId ?? null })

  function seed(name) {
    const past = [['釉色茶罐摆在圆形展台上，清晨窗光斜照', 'product', '1:1', 3], ['春茶上新海报，大字「茶」，配远山', 'poster', '3:4', 5], ['戴斗笠的旅人，披风与长剑，三视图', 'character', '4:3', 26]].map(([prompt, styleId, ratio, hours], i) => {
      const image = asset(png(...SIZE[ratio], i + 1))
      const createdAt = Date.now() - hours * 3600e3
      return { job: { id: `${name}-j${i}`, canvasId: `${name}-c2`, nodeId: `${name}-g${i + 1}`, styleId, source: 'shared', prompt, ratio, status: 'done', progress: 1, createdAt, finishedAt: createdAt, url: image.url }, work: { id: `${name}-w${i}`, jobId: `${name}-j${i}`, title: prompt.slice(0, 6), styleId, prompt, ratio, url: image.url, createdAt } }
    })
    const result = ({ job }) => ({ jobId: job.id, url: job.url, styleId: job.styleId, ratio: job.ratio, prompt: job.prompt })
    const ref = asset(png(600, 450, 9))
    return {
      canvases: new Map([
        [`${name}-c1`, { id: `${name}-c1`, name: '角色设定与分镜', view: null, extra: '前端不认识的字段', nodes: [
          { id: 't1', type: 'text', x: 0, y: 0, title: '创意描述', text: '雨后的江南石板桥，穿素雅风衣的少女撑透明伞回眸' },
          { id: 'r1', type: 'ref', x: 0, y: 268, name: '江南石桥', image: { kind: 'remote', url: ref.url, assetId: ref.id, width: 600, height: 450 }, weight: 60 },
          gen('n1', 392, 'portrait', '3:4', '雨后的江南石板桥，配色参考 @江南石桥', true, null),
        ], edges: [{ id: 'e1', from: 't1', to: 'n1' }, { id: 'e2', from: 'r1', to: 'n1' }] }],
        [`${name}-c2`, { id: `${name}-c2`, name: '电商主图草稿', view: null, nodes: [
          { id: 't2', type: 'text', x: 0, y: 40, title: '卖点文案', text: '春茶新品上市' },
          gen(`${name}-g1`, 380, 'product', '1:1', '', true, result(past[0])), gen(`${name}-g2`, 844, 'poster', '3:4', past[1].job.prompt, false, result(past[1])),
        ], edges: [{ id: 'e3', from: 't2', to: `${name}-g1` }] }],
      ]),
      jobs: past.slice(0, 2).map((p) => p.job), works: past.map((p) => p.work), sessions: new Map(), templates: [], stars: [], channels: publicChannels(), keys: new Map(),
    }
  }

  const be = {
    log: [],
    /** 键是「GET /_studio/works」这样的前缀，值是 { status, message } 或函数 */
    fail: {},
    /** 取过的图片地址，带参数 */
    images: [],
    /** 同上，值是毫秒 */
    slow: {},
    /** 答案先算好、过一会儿才送到：{ 'GET /_studio/gpu': 1500 } */
    late: {},
    /** 下一个任务会失败，值是原因 */
    failJob: null,
    users: { friend01: { user: { id: 'friend01', username: 'friend01', displayName: '朋友01', role: 'friend' }, password: 'pw-friend', data: seed('friend01') }, admin: { user: { id: 'admin', username: 'admin', displayName: '管理员', role: 'admin' }, password: 'pw-admin', data: seed('admin') } },
    /** 我的模板，所有人的放在一起 */
    mine: [],
    /** 助手的一轮：函数收到请求内容，返回 { text, calls }；不给就当这个模型不会用工具 */
    agent: null,
    /** 一次出几张时最多排上几张 */
    room: 4,
    /** 没有任务时显卡的状态：null 关着，waking 正在开，idle 开着 */
    power: null,
    /** 显卡用不了：{ reason, retryInSec, canWake } */
    down: null,
    /** 还要多久能用、没人用还有多久关，以及每个任务的等待；都由用例给 */
    times: {},
    waits: () => ({}),
    handoffs: [],
    monthly: { used: 12.46, limit: 150 },
    members: [
      { id: 'admin', username: 'admin', name: '管理员', role: 'admin', status: 'active', lastLoginAt: Date.now() - 60_000, gpuDaily: null, apiDaily: null, gpuToday: 6, apiToday: 0, canvases: 2, images: 24 },
      { id: 'friend01', username: 'friend01', name: '朋友01', role: 'friend', status: 'active', lastLoginAt: Date.now() - 2 * 3600e3, gpuDaily: 30, apiDaily: 10, gpuToday: 3, apiToday: 0, canvases: 1, images: 6 },
      { id: 'friend02', username: 'friend02', name: '朋友02', role: 'friend', status: 'active', lastLoginAt: null, gpuDaily: 30, apiDaily: 0, gpuToday: 0, apiToday: 0, canvases: 0, images: 0 },
    ],
    /** 节点编辑器载入要多久，毫秒 */
    editorDelay: 0,
    /** 网关还没换新版：编辑器不会传话 */
    oldGate: false,
    /** 显卡走到哪一步由用例推进，不看时间，机器再慢结果也一样：waking → queued → running → done */
    stage: 'waking',
    go(stage) { be.stage = stage; if (stage === 'done') finish() },
    /** 只画完前几张，其余继续等 */
    finishSome(n) { finish(n) },
    signIn(name) { const c = id('ck'); cookies.set(c, name); return c },
    expireAll() { cookies.clear() },
    sent: (method, path) => be.log.filter((r) => r.method === method && r.path.startsWith(path)),
  }

  const live = (j) => j.status === 'queued' || j.status === 'running'
  function finish(n = Infinity) {
    for (const { data } of Object.values(be.users)) for (const j of data.jobs.filter(live).slice(0, n)) {
      j.finishedAt = Date.now()
      if (j.willFail) { j.status = 'failed'; j.error = j.willFail; continue }
      j.status = 'done'; j.progress = 1; j.url = asset(png(...SIZE[j.ratio], next)).url.replace('/assets/', '/comfy-asset/')
      data.works.unshift({ id: `w-${j.id}`, jobId: j.id, title: j.prompt.slice(0, 8), styleId: j.styleId, prompt: j.prompt, ratio: j.ratio, url: j.url, modelLabel: j.modelLabel, createdAt: Date.now() })
    }
    if (n === Infinity) be.stage = 'waking'
  }
  const jobsNow = (data) => {
    if (be.stage === 'running') for (const j of data.jobs.filter(live)) { j.status = 'running'; j.progress = 0.42 }
    return data.jobs
  }
  function gpu(name) {
    if (be.down) return { kind: 'unavailable', retryInSec: null, canWake: false, ...be.down }
    const shared = Object.entries(be.users).flatMap(([owner, u]) => jobsNow(u.data).filter((j) => j.source === 'shared').map((j) => ({ ...j, owner })))
    const mine = shared.find((j) => live(j) && j.owner === name) ?? shared.find(live)
    if (!mine && be.power) return be.power === 'idle' ? { kind: 'idle', sleepInSec: 9000 } : { kind: 'waking', progress: 0.2, stage: '正在准备运行环境' }
    if (!mine) return shared.some((j) => j.status === 'done' && Date.now() - j.finishedAt < 60_000) ? { kind: 'idle', sleepInSec: 1080 } : { kind: 'sleeping' }
    if (be.stage === 'waking') return { kind: 'waking', progress: 0.5, stage: '载入画风模型' }
    return mine.status === 'queued' ? { kind: 'queued', ahead: 1 } : { kind: 'generating', progress: mine.progress, styleName: mine.owner === name ? '自然人像' : '其他成员' }
  }
  const publicChannel = (c) => ({ ...c, apiKey: undefined })
  /** 管理员收到原样的公益接口，另有一份按模型名汇总好的 */
  const channelList = (data, user) => {
    if (user.role !== 'admin') return { channels: data.channels.map(publicChannel) }
    const labels = [...new Set(data.channels.filter((c) => c.scope === 'public' && c.protocol === 'openai-images').flatMap((c) => c.models.filter((m) => m.enabled).map((m) => m.label)))]
    return { channels: data.channels.map((c) => publicChannel({ baseUrl: 'https://public.example.com/v1', ...c })), imageModels: labels.map((label) => ({ id: `public:image:${label}`, source: `public:image:${label}`, label, kind: 'image', scope: 'public', parameters: {} })) }
  }

  function manage(req, path, body, user) {
    const err = (status, message) => ({ status, json: { error: { message } } })
    if (user.role !== 'admin') return err(403, '只有管理员能管理账号')
    const [, , , what, id, sub] = path.split('/')
    const m = be.members.find((x) => x.id === id)
    if (what === 'monthly') be.monthly.limit = body.limit
    else if (req.method === 'POST') {
      if (be.members.some((x) => x.username === body.username)) return err(409, '这个登录名已经有人用了')
      const { password, ...rest } = body
      be.members.push({ role: 'friend', lastLoginAt: null, gpuToday: 0, apiToday: 0, canvases: 0, images: 0, status: 'active', ...rest, id: body.username, name: body.name || body.username })
    } else if (req.method === 'PUT') { const { password, ...rest } = body; Object.assign(m, rest) }
    else if (req.method === 'DELETE') { if (sub) be.members = be.members.filter((x) => x !== m); else m.status = 'deleted' }
    return { json: { members: be.members, monthly: be.monthly } }
  }

  const DAY = 86400e3
  function works(req, data) {
    const p = new URL(req.url, 'http://x').searchParams; const view = p.get('view') ?? 'all'; const at = Number(p.get('cursor') ?? 0)
    const words = (p.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const all = data.works.filter((w) => (view === 'trash' ? w.deletedAt : !w.deletedAt && (view !== 'starred' || w.starred)) && words.every((x) => w.prompt.toLowerCase().includes(x)))
    return { json: { works: all.slice(at, at + 60).map((w) => ({ starred: false, ...w, expiresAt: w.deletedAt ? w.deletedAt + 3 * DAY : null })), total: all.length, next: all.length > at + 60 ? String(at + 60) : null } }
  }
  function library(req, path, body, data, user) {
    const err = (status, message) => ({ status, json: { error: { message } } })
    const id = path.split('/')[3]; const t = be.mine.find((x) => x.id === id && x.owner === user.id)
    if (body?.shared && user.role !== 'admin') return err(403, '只有管理员能把模板给所有人用')
    if (path === '/_studio/template-stars') data.stars = body.on ? [body.id, ...data.stars] : data.stars.filter((x) => x !== body.id)
    else if (req.method === 'POST') { const nid = `my_${next++}`; be.mine.unshift({ id: nid, owner: user.id, name: body.name, shared: !!body.shared, card: body.card, image: body.image, createdAt: Date.now() }) }
    else if (req.method !== 'GET' && !t) return err(404, '没有找到这个模板，请刷新后再看')
    else if (req.method === 'PUT') Object.assign(t, body)
    else if (req.method === 'DELETE') be.mine = be.mine.filter((x) => x !== t)
    return { json: { templates: be.mine.filter((x) => x.owner === user.id || x.shared).map(({ owner, image, ...x }) => ({ ...x, mine: owner === user.id, preview: `/_studio/my-templates/${x.id}/preview` })), stars: data.stars } }
  }

  async function handle(req, path, body, data, user) {
    if (/^\/_studio\/(my-templates|template-stars)/.test(path)) return library(req, path, body, data, user)
    if (/^\/_studio\/admin\/(members|monthly)/.test(path)) return manage(req, path, body, user)
    const m = `${req.method} ${path.replace(/^(\/_studio\/(?:canvases|sessions|channels|jobs))\/(?!test$|fetch-models$)[^/]+/, '$1/:id')}`
    const rid = decodeURIComponent(path.split('/')[3] ?? '')
    const err = (status, message) => ({ status, json: { error: { message } } })
    switch (m) {
      case 'GET /_studio/me': return { json: { user, ...channelList(data, user) } }
      case 'GET /_studio/quota': { const m = be.members.find((x) => x.id === user.id); return { json: { quota: { gpu: { used: m.gpuToday, limit: m.gpuDaily }, api: { used: m.apiToday, limit: m.apiDaily } } } } }
      case 'GET /_studio/gpu': return { json: { gpu: { ...gpu(user.id), ...be.times }, waits: Object.fromEntries(data.jobs.filter(live).map((j, i) => [j.id, be.waits(j, i)]).filter(([, w]) => w)) } }
      case 'POST /_studio/gpu/wake': { be.down = null; const started = be.power === null; be.power = 'waking'; return { status: 202, json: { started, state: 'allocating' } } }
      case 'GET /_studio/canvases': return { json: { canvases: [...data.canvases.values()] } }
      // 服务器自己起编号，前端必须跟着换
      case 'POST /_studio/canvases': { const c = { ...body, id: id('cv') }; data.canvases.set(c.id, c); return { json: { canvas: c } } }
      case 'PUT /_studio/canvases/:id': if (!data.canvases.has(rid)) return err(404, '画布不存在'); data.canvases.set(rid, { ...body, id: rid }); return { json: { canvas: data.canvases.get(rid) } }
      case 'DELETE /_studio/canvases/:id': data.canvases.delete(rid); return { json: { ok: true } }
      case 'POST /_studio/assets': { const [, type, b64] = /^data:([^;]+);base64,(.+)$/.exec(body.dataUrl); return { json: { asset: asset(Buffer.from(b64, 'base64'), type) } } }
      case 'GET /_studio/jobs': return { json: { jobs: jobsNow(data) } }
      case 'POST /_studio/jobs': {
        if (!data.canvases.has(body.canvasId)) return err(400, '画布不存在')
        if (body.references.some((r) => !assets.has(r.assetId ?? r.url?.split('/').pop()))) return err(400, '参考图不存在')
        const { count = 1, ...one } = body
        const jobs = Array.from({ length: Math.min(count, be.room) }, (_, i) => ({ ...one, modelLabel: { upscale: 'SeedVR2', cutout: 'BiRefNet v2' }[body.mode], id: id('job'), status: 'queued', progress: 0, createdAt: Date.now(), finishedAt: null, willFail: i ? null : be.failJob }))
        be.failJob = null; data.jobs.unshift(...jobs); return { status: 202, json: { job: jobs[0], jobs, warning: jobs.length < count ? `只排上了 ${jobs.length} 张：排队的任务太多了` : '' } }
      }
      case 'POST /_studio/jobs/:id/cancel': { const j = data.jobs.find((x) => x.id === rid); if (!j || !live(j)) return err(409, '这张已经结束了，不用取消'); j.status = 'cancelled'; j.finishedAt = Date.now(); return { json: { job: j } } }
      case 'GET /_studio/works': return works(req, data)
      case 'POST /_studio/works/update': for (const w of data.works.filter((w) => body.ids.includes(w.id))) { if ('starred' in body) w.starred = body.starred; if ('deleted' in body) w.deletedAt = body.deleted ? Date.now() : undefined } return { json: { ok: true } }
      case 'GET /_studio/sessions': return { json: { sessions: [...data.sessions.values()].map(({ messages, ...s }) => s) } }
      case 'POST /_studio/sessions': { const s = { id: id('se'), title: body.title, messages: [], updatedAt: Date.now() }; data.sessions.set(s.id, s); return { json: { session: s } } }
      case 'GET /_studio/sessions/:id': return data.sessions.has(rid) ? { json: { session: data.sessions.get(rid) } } : err(404, '会话不存在')
      case 'PUT /_studio/sessions/:id': if (!data.sessions.has(rid)) return err(404, '会话不存在'); data.sessions.set(rid, { id: rid, ...body, updatedAt: Date.now() }); return { json: { ok: true } }
      case 'GET /_studio/templates': return { json: { ids: data.templates } }
      case 'PUT /_studio/templates': data.templates = body.ids; return { json: { ids: data.templates } }
      case 'POST /_studio/templates/pick': return { json: { ids: /海报/.test(body.need) ? ['builtin-image-prompt-writer', 'builtin-copy-polish', '不存在的模板'] : [] } }
      case 'POST /_studio/chat': {
        if (!data.sessions.has(body.sessionId)) return err(404, '会话不存在')
        const text = `收到：${body.text}`
        if (/只回一段话/.test(body.text)) return { json: { text, suggestions: [] } }
        const labels = /分镜/.test(body.text) ? ['第一格', '第二格', '第三格', '第四格'] : ['稳妥版', '换个侧重']
        return { json: { text, suggestions: labels.map((label) => ({ label, text: `${label}：${body.references[0]?.text ?? body.text}` })) } }
      }
      case 'POST /_studio/agent': {
        if (!be.agent) return { status: 422, json: { error: { code: 'tools_unsupported', message: '这个模型不会使用工具' } } }
        const { text = '', calls = [] } = await be.agent(body)
        return { json: { text, calls: calls.map((c, i) => ({ id: `c${body.turns.length}-${i}`, ...c })), raw: [{ role: 'assistant', content: text }], protocol: 'openai-chat' } }
      }
      case 'POST /_studio/polish': return { json: { text: `${body.text}，柔光，${body.styleName}` } }
      case 'GET /_studio/channels': return { json: channelList(data, user) }
      case 'POST /_studio/channels': { const { apiKey, ...c } = body; const ch = { ...c, id: id('ch'), scope: c.scope === 'public' && user.role === 'admin' ? 'public' : 'personal', hasApiKey: !!apiKey }; data.keys.set(ch.id, apiKey); data.channels.push(ch); return { json: { channel: ch } } }
      case 'PUT /_studio/channels/:id': { const at = data.channels.findIndex((c) => c.id === rid); if (at < 0) return err(404, '接口不存在'); const { apiKey, ...c } = body; if (apiKey !== undefined) data.keys.set(rid, apiKey); data.channels[at] = { ...data.channels[at], ...c, hasApiKey: data.channels[at].scope === 'public' || !!data.keys.get(rid) }; return { json: { channel: data.channels[at] } } }
      case 'DELETE /_studio/channels/:id': data.channels = data.channels.filter((c) => c.id !== rid); return { json: { ok: true } }
      case 'POST /_studio/channels/test': case 'POST /_studio/channels/fetch-models': {
        const host = new URL(body.baseUrl).hostname.split('.')[0]
        if (!body.apiKey && !data.keys.get(body.channelId)) return err(400, '没有密钥')
        if (host === 'missing') return { status: 404, raw: '' }
        if (host === 'html') return { raw: '<!doctype html>' }
        if (host === 'denied') return err(400, '接口返回 HTTP 401')
        if (host === 'refused') return path.endsWith('/test') ? { json: { ok: false, message: 'API Key 不对或已失效（401）' } } : err(400, 'API Key 不对或已失效（401）')
        if (host === 'slow') await new Promise((ok) => setTimeout(ok, 900))
        if (path.endsWith('/test') && body.model) { await new Promise((ok) => setTimeout(ok, 300)); return { json: { ok: true, message: `${body.model} 能对话，会调用工具，走 Responses 接口，用时 8 秒`, supportsTools: true, usedProtocol: 'openai-responses' } } }
        return { json: path.endsWith('/test') ? { ok: true, message: '连通正常，发现 3 个模型' } : { ok: true, models: MODELS[host] ?? MODELS.alpha } }
      }
      case 'POST /_studio/admin/editor-graph': return user.role === 'admin' ? { json: { graph: { 1: { class_type: 'LoadImage', inputs: {} }, 2: { class_type: 'KSampler', inputs: {} } } } } : err(403, '仅管理员可用')
      case 'POST /_studio/admin/comfy-handoff': return user.role === 'admin' ? { json: { code: 'one-time-code', url: '/comfy/enter' } } : err(403, '仅管理员可用')
      default: return err(404, `接口不存在 ${m}`)
    }
  }

  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0]
    const chunks = []
    req.on('data', (d) => chunks.push(d)).on('end', async () => {
      const raw = Buffer.concat(chunks).toString()
      const send = ({ status = 200, json, raw: text }, headers = {}) => { if (!res.destroyed) res.writeHead(status, { 'content-type': json ? 'application/json' : 'text/html', ...headers }).end(json ? JSON.stringify(json) : text) }
      if (path === '/comfy/enter') { be.handoffs.push({ method: req.method, url: req.url, body: raw }); await new Promise((ok) => setTimeout(ok, be.editorDelay)); return send({ raw: be.oldGate ? editorPage('') : editorPage(`<script>${BRIDGE.replace('__HOME__', JSON.stringify(`http://${req.headers.host}`))}</script>`) }) }
      if (!path.startsWith('/api/') && !path.startsWith('/_studio/')) {
        const p = path === '/' ? '/index.html' : decodeURIComponent(path)
        if (!files.has(p)) return res.writeHead(404).end()
        return res.writeHead(200, { 'content-type': mime(p) }).end(files.get(p))
      }
      const cookie = /studio=(\w+)/.exec(req.headers.cookie ?? '')?.[1]
      const name = cookies.get(cookie)
      if (/\/my-templates\/\w+\/preview$/.test(path)) { const t = be.mine.find((x) => x.id === path.split('/')[3]); const a = t && assets.get(t.image.split('/').pop()); return a ? res.writeHead(200, { 'content-type': a.type }).end(a.buf) : res.writeHead(404).end() }
      if (/^\/_studio\/(comfy-)?assets?\//.test(path)) { be.images.push(req.url); const a = assets.get(path.split('/')[3]); if (name && a && /[?&]info=1/.test(req.url)) return send({ json: { width: a.buf.readUInt32BE(16), height: a.buf.readUInt32BE(20), bytes: a.buf.length, format: 'PNG' } }); return name && a ? res.writeHead(200, { 'content-type': a.type }).end(a.buf) : res.writeHead(404).end() }
      const body = raw ? JSON.parse(raw) : undefined
      const key = `${req.method} ${path}`
      be.log.push({ method: req.method, path, body, user: name, url: req.url })
      const slow = Object.entries(be.slow).find(([k]) => key.startsWith(k))
      if (slow) await new Promise((ok) => setTimeout(ok, slow[1]))
      const bad = Object.entries(be.fail).find(([k, v]) => v && key.startsWith(k))
      if (bad) return send(bad[1].html ? { raw: '<!doctype html>' } : { status: bad[1].status, json: { error: { message: bad[1].message } } })
      const user = name && be.users[name]
      if (key === 'POST /api/auth/login') {
        const u = be.users[body.username]
        return u && u.password === body.password ? send({ json: { user: u.user } }, { 'set-cookie': `studio=${be.signIn(body.username)}; Path=/; HttpOnly; SameSite=Lax` }) : send({ status: 401, json: { code: 401, data: null, msg: '用户名或密码不对' } })
      }
      if (!user) return send({ status: 401, json: { error: { message: '请先登录' } } })
      if (key === 'GET /api/auth/session') return send({ json: { user: user.user } })
      if (key === 'POST /api/auth/logout') { cookies.delete(cookie); return send({ json: { ok: true } }) }
      if (key === 'POST /api/auth/profile/password') {
        const u = be.users[name]
        if (u.password !== body.currentPassword) return send({ status: 401, json: { code: 401, data: null, msg: '当前密码不正确' } })
        u.password = body.newPassword
        for (const [c, n] of cookies) if (n === name) cookies.delete(c)
        return send({ json: { data: { changed: true } } })
      }
      const late = Object.entries(be.late).find(([k]) => key.startsWith(k))
      const answer = await handle(req, path, body, user.data, user.user)
      if (!late) return send(answer)
      const then = structuredClone(answer)
      await new Promise((ok) => setTimeout(ok, late[1]))
      send(then)
    })
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  be.origin = `http://127.0.0.1:${server.address().port}`
  be.close = () => { server.closeAllConnections(); server.close() }
  return be
}
