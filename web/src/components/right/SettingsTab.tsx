import { CircleAlert, CircleCheck, LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cx, uid } from '../../lib/format'
import * as api from '../../lib/api'
import { reasonOf } from '../../lib/http'
import { enabledModels, kindOf, modelOptions, PUBLIC_GROUP } from '../../lib/models'
import { isAdmin, useStudio, type SettingsView } from '../../store/studio'
import { openDialog, saveChannel, toast, toggleModel } from '../../store/ui'
import type { ApiChannel, ChannelDraft, ChannelModel, ChannelProtocol, ModelKind } from '../../types'
import { CapIcons, type CapKey } from '../ui/CapIcons'
import { TemplateSection } from './TemplateSection'

const VIEWS: { value: SettingsView; label: string }[] = [
  { value: 'chat', label: '对话API' },
  { value: 'image', label: '生图API' },
  { value: 'templates', label: '提示词模板' },
]
/** 生图只有一种协议，不用选 */
const CHAT_PROTOCOLS: { value: ChannelProtocol; label: string }[] = [
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'openai-chat', label: 'Chat Completions' },
]

type Change = (fn: (c: ChannelDraft) => ChannelDraft) => void

type Owner = ApiChannel['scope']
const NAME: Record<Owner, string> = { public: '公益接口', personal: '我的接口' }

const blankChannel = (kind: ModelKind, scope: Owner): ChannelDraft => ({
  id: `ch_${uid()}`, scope, name: NAME[scope], protocol: kind === 'image' ? 'openai-images' : 'openai-responses', baseUrl: '', apiKey: '', hasApiKey: false, enabled: true, models: [],
})

function problemOf(c: ChannelDraft) {
  try {
    if (!/^https?:$/.test(new URL(c.baseUrl.trim()).protocol)) throw 0
  } catch {
    return '请先填写以 https:// 开头的接口地址'
  }
  return c.hasApiKey || c.apiKey.trim() ? null : '请先填写 API Key'
}

function ModelRows({ models, onToggle, onCap }: { models: ChannelModel[]; onToggle: (id: string) => void; onCap?: (id: string, key: CapKey) => void }) {
  return (
    <ul className="-mx-1.5 max-h-72 overflow-y-auto">
      {models.map((m) => (
        <li key={m.id} className="flex items-center rounded-lg pr-1.5 hover:bg-hover">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 py-1.5">
            <input type="checkbox" checked={m.enabled} onChange={() => onToggle(m.id)} className="shrink-0 accent-[var(--accent)]" />
            <span className="truncate" title={m.label}>{m.label}</span>
          </label>
          {onCap && m.kind === 'chat' && <CapIcons model={m} onToggle={(key) => onCap(m.id, key)} />}
        </li>
      ))}
    </ul>
  )
}

/** 填写、测试接口，获取模型。savedUrl 是服务器上存着的地址，新接口没有 */
function ChannelForm({ channel, savedUrl, onChange, onClose }: { channel: ChannelDraft; savedUrl?: string; onChange: Change; onClose: () => void }) {
  const [manual, setManual] = useState('')
  const [status, setStatus] = useState<{ ok: boolean; text: string; busy?: true } | null>(null)
  const [busy, setBusy] = useState<'test' | 'models' | 'save' | null>(null)
  const request = useRef<AbortController | null>(null)
  const kind = kindOf(channel.protocol)
  const saved = savedUrl !== undefined

  /** 填写一变，进行中的请求和上一次的结果都不再作数 */
  const reset = () => {
    request.current?.abort()
    request.current = null
    setBusy(null)
    setStatus(null)
  }
  useEffect(() => () => request.current?.abort(), [])

  const patch = (p: Partial<ChannelDraft>) => {
    reset()
    onChange((c) => ({ ...c, ...p }))
  }
  /** 地址或协议变了就是另一个接口，原来的模型立刻清空 */
  const move = (p: Partial<Pick<ApiChannel, 'baseUrl' | 'protocol'>>) => patch({ ...p, models: [] })

  /** 存着的密钥只给原来的地址用，不能跟着发到新地址 */
  const moved = saved && channel.hasApiKey && !channel.apiKey.trim() && channel.baseUrl.trim().replace(/\/+$/, '') !== savedUrl.replace(/\/+$/, '')
  const problemNow = () => problemOf(channel) ?? (moved ? '换了接口地址，请重新填写 API Key' : null)

  const run = async (what: 'test' | 'models') => {
    reset()
    const problem = problemNow()
    if (problem) return setStatus({ ok: false, text: problem })
    const ctrl = new AbortController()
    request.current = ctrl
    setBusy(what)
    try {
      let text: string
      if (what === 'test') {
        const model = kind === 'chat' ? channel.models.find((m) => m.enabled)?.id : undefined
        if (model) setStatus({ ok: true, busy: true, text: `正在让 ${model} 试着调用工具，慢的接口要等半分钟以上` })
        const got = await api.testChannel(channel, saved, ctrl.signal, model)
        if (ctrl.signal.aborted) return
        if (got.tools !== undefined) editModel(model!, () => ({ supportsTools: got.tools }))
        text = kind === 'chat' && !model ? `${got.text}。勾选一个模型再测，还能看它会不会调用工具` : got.text
      } else {
        const found = await api.fetchModels(channel, saved, ctrl.signal)
        if (ctrl.signal.aborted) return
        // 整表替换；只沿用仍然存在的模型的勾选
        onChange((c) => {
          const on = new Set(c.models.filter((m) => m.enabled).map((m) => m.id))
          // 只有一个模型就不用挑了
          return { ...c, models: found.map((m) => ({ ...m, enabled: on.has(m.id) || (found.length === 1 && !c.models.length) })) }
        })
        text = found.length === 1 ? '获取到 1 个模型，已勾上，点「保存接口」就能用' : `获取到 ${found.length} 个模型，勾选要用的，再点「保存接口」`
      }
      if (!ctrl.signal.aborted) setStatus({ ok: true, text })
    } catch (err) {
      if (!ctrl.signal.aborted) setStatus({ ok: false, text: reasonOf(err) })
    } finally {
      if (request.current === ctrl) setBusy(null)
    }
  }

  const save = async () => {
    reset()
    const problem = problemNow()
    if (problem) return setStatus({ ok: false, text: problem })
    setBusy('save')
    try {
      await saveChannel(channel, !saved)
      toast(channel.scope === 'public' ? '已保存，大家刷新页面后就能用' : '已保存我的接口')
      onClose()
    } catch (err) {
      setStatus({ ok: false, text: `没有保存成功：${reasonOf(err)}` })
      setBusy(null)
    }
  }

  const editModel = (id: string, fn: (m: ChannelModel) => Partial<ChannelModel>) => onChange((c) => ({ ...c, models: c.models.map((m) => (m.id === id ? { ...m, ...fn(m) } : m)) }))

  const addManual = () => {
    const id = manual.trim()
    if (!id) return
    if (channel.models.some((m) => m.id === id)) return toast('这个模型已经在列表里了')
    onChange((c) => ({ ...c, models: [...c.models, { id, label: id, kind, enabled: true, supportsTools: false, supportsImageInput: false, supportsReasoning: false }] }))
    setManual('')
  }

  return (
    <div className="space-y-2">
      <input value={channel.name} onChange={(e) => onChange((c) => ({ ...c, name: e.target.value }))} aria-label="接口名称" placeholder="接口名称" maxLength={24} className="field" />
      {kind === 'chat' && (
        <select value={channel.protocol} onChange={(e) => move({ protocol: e.target.value as ChannelProtocol })} aria-label="接口协议" className="field">
          {CHAT_PROTOCOLS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
      )}
      <input value={channel.baseUrl} onChange={(e) => move({ baseUrl: e.target.value })} aria-label="接口地址" placeholder="https://api.example.com/v1" spellCheck={false} className="field" />
      <input type="password" value={channel.apiKey} onChange={(e) => patch({ apiKey: e.target.value })} aria-label="API Key" placeholder={channel.hasApiKey ? '已配置，要换再填' : '粘贴 API Key'} autoComplete="new-password" className="field" />
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={busy !== null} onClick={() => void run('test')} className="btn h-8 disabled:opacity-60">{busy === 'test' && <LoaderCircle size={13} className="animate-spin" />}测试连通性</button>
        <button type="button" disabled={busy !== null} onClick={() => void run('models')} className="btn h-8 disabled:opacity-60">{busy === 'models' && <LoaderCircle size={13} className="animate-spin" />}获取模型</button>
      </div>
      {status && (
        <p role="status" className={cx('flex items-start gap-1.5 text-xs', status.busy ? 'text-ink-2' : status.ok ? 'text-live' : 'text-danger')}>
          {status.busy ? <LoaderCircle size={14} className="mt-0.5 shrink-0 animate-spin" /> : status.ok ? <CircleCheck size={14} className="mt-0.5 shrink-0" /> : <CircleAlert size={14} className="mt-0.5 shrink-0" />}
          <span className="min-w-0 break-words">{status.text}</span>
        </p>
      )}
      <ModelRows models={channel.models} onToggle={(id) => editModel(id, (m) => ({ enabled: !m.enabled }))} onCap={(id, key) => editModel(id, (m) => ({ [key]: !m[key] }))} />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          addManual()
        }}
      >
        <input value={manual} onChange={(e) => setManual(e.target.value)} aria-label="手动填写模型" placeholder="手动填写模型名" spellCheck={false} className="field" />
        <button className="btn shrink-0">添加</button>
      </form>
      <div className="flex gap-2 pt-1">
        <button type="button" disabled={busy === 'save'} onClick={onClose} className="btn flex-1">取消</button>
        <button type="button" disabled={busy === 'save'} onClick={() => void save()} className="btn-primary flex-1 disabled:opacity-60">{busy === 'save' ? '正在保存' : '保存接口'}</button>
      </div>
    </div>
  )
}

/** 公益模型：几个接口合在一起，成员只看得到有哪些模型 */
function PublicGroup({ channels, kind }: { channels: ApiChannel[]; kind: ModelKind }) {
  const options = modelOptions(channels.filter((c) => c.scope === 'public'), kind).filter((o) => o.enabled)
  if (!options.length) return null
  return (
    <section aria-label={PUBLIC_GROUP} data-testid="channel" className="border-t border-line py-3 first:border-t-0 first:pt-0">
      <h3 className="mb-1 flex h-7 items-center font-semibold">{PUBLIC_GROUP}</h3>
      <ul className="max-h-72 overflow-y-auto">{options.map((o) => <li key={o.key} title={o.label} className="truncate py-1.5">{o.label}</li>)}</ul>
    </section>
  )
}

/** 能改的接口：自己的，管理员还有公益的 */
function ChannelGroup({ channel, draft, onEdit, onChange, onClose }: { channel: ApiChannel; draft?: ChannelDraft; onEdit: () => void; onChange: Change; onClose: () => void }) {
  const name = channel.name.trim() || NAME[channel.scope]
  const toggle = (id: string) => {
    const model = channel.models.find((m) => m.id === id)
    if (model) toggleModel({ enabled: model.enabled, members: [{ channelId: channel.id, model }] })
  }
  return (
    <section aria-label={name} data-testid="channel" className="border-t border-line py-3 first:border-t-0 first:pt-0">
      <div className="mb-1 flex h-7 items-center justify-between">
        <h3 className="truncate font-semibold">{name}</h3>
        <span className="-mr-1.5 flex shrink-0">
          <button onClick={draft ? onClose : onEdit} aria-expanded={!!draft} aria-label={`编辑 ${name}`} title={draft ? '收起，不保存改动' : '编辑'} className={cx('rounded-md p-1.5 hover:bg-hover hover:text-ink', draft ? 'bg-hover text-ink' : 'text-ink-3')}><Pencil size={14} /></button>
          <button onClick={() => openDialog({ kind: 'delete-channel', id: channel.id })} aria-label={`删除 ${name}`} title="删除" className="rounded-md p-1.5 text-ink-3 hover:bg-hover hover:text-danger"><Trash2 size={14} /></button>
        </span>
      </div>
      {draft ? <ChannelForm channel={draft} savedUrl={channel.baseUrl} onChange={onChange} onClose={onClose} /> : <ModelRows models={channel.models} onToggle={toggle} />}
      {!draft && !channel.models.length && <button onClick={onEdit} className="text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink">还没有模型，去获取或手动填写</button>}
    </section>
  )
}

/** 正在填的表单：新接口按归属和类别存，已有的按接口 ID 存 */
type Drafts = Record<string, ChannelDraft | undefined>
interface Editing { kind: ModelKind; drafts: Drafts; setDrafts: React.Dispatch<React.SetStateAction<Drafts>> }

/** 一组能改的接口，末尾是添加按钮 */
function Editable({ list, scope, kind, drafts, setDrafts }: Editing & { list: ApiChannel[]; scope: Owner }) {
  const slot = `${scope}-${kind}`
  const fresh = drafts[slot]
  const open = (key: string, draft?: ChannelDraft) => setDrafts((d) => ({ ...d, [key]: draft }))
  // 迟到的探测结果只能写回还开着的那份
  const change = (key: string, id: string): Change => (fn) => setDrafts((d) => (d[key]?.id === id ? { ...d, [key]: fn(d[key]) } : d))
  return (
    <>
      {list.map((ch) => (
        <ChannelGroup key={ch.id} channel={ch} draft={drafts[ch.id]} onEdit={() => open(ch.id, { ...ch, apiKey: '' })} onChange={change(ch.id, ch.id)} onClose={() => open(ch.id)} />
      ))}
      {fresh ? (
        <section aria-label="新接口" className="border-t border-line py-3">
          <h3 className="mb-2 font-semibold">{scope === 'public' ? '新的公益接口' : '新接口'}</h3>
          <ChannelForm key={fresh.id} channel={fresh} onChange={change(slot, fresh.id)} onClose={() => open(slot)} />
        </section>
      ) : (
        <button onClick={() => open(slot, blankChannel(kind, scope))} className="btn mt-1 w-full">
          <Plus size={15} />
          添加{NAME[scope]}
        </button>
      )}
    </>
  )
}

function ChannelSection(editing: Editing) {
  const { kind } = editing
  const admin = useStudio(isAdmin)
  const channels = useStudio((s) => s.spaces[s.userId].channels)
  const of = (scope: Owner) => channels.filter((c) => c.scope === scope && c.id !== 'public-image' && kindOf(c.protocol) === kind)
  const mine = of('personal')
  if (admin) return (
    <>
      <section aria-label="公益接口" className="pb-5">
        <h2 className="text-[15px] font-semibold">公益接口</h2>
        <p className="mb-3 mt-0.5 text-xs text-ink-2">勾选的模型所有人都能用，地址和密钥只有你看得到。{kind === 'image' && '每人每天几张在「账号管理」里设。'}</p>
        <Editable {...editing} scope="public" list={of('public')} />
      </section>
      <section aria-label="我自己的接口" className="border-t border-line pt-4">
        <h2 className="text-[15px] font-semibold">我的接口</h2>
        <p className="mb-3 mt-0.5 text-xs text-ink-2">只有你自己能用。</p>
        <Editable {...editing} scope="personal" list={mine} />
      </section>
    </>
  )
  return (
    <>
      <PublicGroup channels={channels} kind={kind} />
      {!mine.length && !enabledModels(channels, kind).length && !editing.drafts[`personal-${kind}`] && <p className="pb-3 text-ink-2">还没有可用的{kind === 'chat' ? '对话' : '生图'}接口。</p>}
      <Editable {...editing} scope="personal" list={mine} />
    </>
  )
}

export function SettingsTab() {
  const view = useStudio((s) => s.settingsView)
  // 没保存的表单留在这里，在三个选项之间切换不会丢
  const [drafts, setDrafts] = useState<Drafts>({})
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pb-3 pt-4">
        <div role="group" aria-label="设置分类" className="grid grid-cols-3 gap-1 rounded-xl bg-sunken p-1">
          {VIEWS.map((v) => (
            <button key={v.value} aria-pressed={view === v.value} onClick={() => useStudio.setState({ settingsView: v.value })} className={cx('h-8 rounded-lg transition-colors', view === v.value ? 'bg-accent font-semibold text-on-accent' : 'text-ink-2 hover:bg-hover hover:text-ink')}>
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {/* key：换选项时从头看起 */}
      <div key={view} className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-1">
        {view === 'templates' ? <TemplateSection /> : <ChannelSection kind={view} drafts={drafts} setDrafts={setDrafts} />}
      </div>
    </div>
  )
}
