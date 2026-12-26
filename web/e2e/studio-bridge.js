// 画布工坊和节点编辑器之间传话。只认画布那个网站，别的网页发来的一概不理。
((home) => {
  if (window.parent === window) return
  const tell = (type, data) => window.parent.postMessage({ source: 'comfy-editor', type, ...data }, home)
  const app = () => window.app
  const until = async (ok) => { while (!ok()) await new Promise((next) => setTimeout(next, 150)) }
  // 缩放到看得见整张图
  const fit = () => app().extensionManager.command?.execute('Comfy.Canvas.FitView')
  const has = (type) => !!window.LiteGraph?.registered_node_types?.[type]

  // 编辑器取节点清单时要求完全不用存着的，这里改成先问一声有没有变
  const get = window.fetch
  window.fetch = (input, init) => get(input, typeof input === 'string' && /\/object_info$/.test(input) ? { ...init, cache: 'no-cache' } : init)

  // 走到哪一步了。节点图真正画出来才算打开，过渡画面到那时再撤
  const ready = (async () => {
    tell('step', { step: 'code' })
    await until(() => window.comfyAPI?.app)
    tell('step', { step: 'nodes' })
    await until(() => app()?.canvas && !document.getElementById('splash-loader'))
    tell('step', { step: 'graph' })
    await until(() => app().extensionManager?.workflow?.activeWorkflow)
    await new Promise((next) => setTimeout(next, 200))
    listen()
    await fit()
    tell('ready', { nodes: has('KSampler') || has('SaveImage') })
  })()

  // 在这里点运行画出来的图，告诉画布一声。别处画的不报
  const mine = new Set()
  const listen = () => {
    const { api } = app()
    const queue = api.queuePrompt.bind(api)
    api.queuePrompt = async (...args) => {
      const sent = await queue(...args)
      if (sent?.prompt_id) mine.add(sent.prompt_id)
      return sent
    }
    api.addEventListener('executed', ({ detail }) => {
      if (!mine.has(detail?.prompt_id)) return
      const images = (detail.output?.images ?? []).filter((i) => i.type === 'output').map((i) => String(i.filename).replace(/\.\w+$/, ''))
      if (images.length) tell('images', { images })
    })
  }

  const actions = {
    // 只在自带的深浅两套之间换，自己挑过别的配色就不动
    async theme({ theme }) {
      const { setting } = app().extensionManager
      const now = setting.get('Comfy.ColorPalette')
      if ((now === 'dark' || now === 'light') && now !== theme) await setting.set('Comfy.ColorPalette', theme)
    },
    // 在新标签里打开，原来开着的不动
    async load({ graph, name, id }) {
      try {
        if ((await app().loadApiJson(graph, name, { initiator: 'user', newWorkflow: true })) === false) throw new Error('编辑器没有接受这份节点图')
        tell('loaded', { id })
        setTimeout(fit, 300)
      } catch (err) {
        tell('failed', { id, error: String(err?.message ?? err).slice(0, 200) })
      }
    },
  }
  window.addEventListener('message', async ({ origin, source, data }) => {
    if (origin !== home || source !== window.parent || data?.source !== 'canvas-studio' || !Object.hasOwn(actions, data.type)) return
    await ready
    await actions[data.type](data)
  })
})(__HOME__)
