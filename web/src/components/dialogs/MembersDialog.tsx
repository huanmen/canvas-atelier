import { LoaderCircle, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import * as api from '../../lib/api'
import { cx, timeAgo } from '../../lib/format'
import { ApiError, reasonOf } from '../../lib/http'
import { closeDialog } from '../../store/ui'
import type { Member, MemberBook } from '../../types'
import { Dialog } from '../ui/Dialog'

type Panel = 'name' | 'password' | 'delete' | 'purge'
/** 保存成功后关掉展开的那一栏；失败时把原因留在原地 */
type Act = (run: () => Promise<MemberBook>, done?: Notice) => Promise<boolean>
interface Notice { text: string; copy?: string }

/** 去掉容易看错的 0、O、1、l、I */
const LETTERS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const randomPassword = () => Array.from(crypto.getRandomValues(new Uint32Array(10)), (n) => LETTERS[n % LETTERS.length]).join('')
const loginInfo = (username: string, password: string) => `登录名：${username}\n密码：${password}\n${location.origin}`

/** 空着是不限；不是整数返回 undefined */
const parseLimit = (text: string) => (text.trim() === '' ? null : /^\d{1,5}$/.test(text.trim()) ? Number(text) : undefined)
const LIMIT_HINT = '每日张数请填 0 或更大的整数，空着表示不限'

function NumberBox({ value, label, placeholder, className, onSave }: { value: number | null; label: string; placeholder?: string; className?: string; onSave: (text: string) => Promise<boolean> }) {
  const shown = value === null ? '' : String(value)
  const [text, setText] = useState(shown)
  const [busy, setBusy] = useState(false)
  const skip = useRef(false)
  useEffect(() => setText(shown), [shown])
  const save = async () => {
    if (skip.current || text.trim() === shown) return setText(shown)
    setBusy(true)
    if (!(await onSave(text))) setText(shown)
    setBusy(false)
  }
  return (
    <input
      value={text} disabled={busy} inputMode="numeric" aria-label={label} placeholder={placeholder} className={cx('field !px-2 !py-1 text-center tabular-nums disabled:opacity-60', className)}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key !== 'Escape') return
        // 只放弃这一格的修改，不关整个弹窗
        e.preventDefault()
        e.stopPropagation()
        skip.current = true
        e.currentTarget.blur()
        skip.current = false
        setText(shown)
      }}
    />
  )
}

function PasswordInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <span className="flex gap-1.5">
      <input value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder="至少 8 位" autoComplete="off" autoCapitalize="none" spellCheck={false} className="field" />
      <button type="button" onClick={() => onChange(randomPassword())} className="btn">随机生成</button>
    </span>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-ink-2">{label}</span>
      {children}
    </label>
  )
}

function NewMember({ act, busy, onClose }: { act: Act; busy: boolean; onClose: () => void }) {
  const [username, setUsername] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState(randomPassword)
  const [gpu, setGpu] = useState('30')
  const [pub, setPub] = useState('10')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const made = await act(() => {
      const [gpuDaily, apiDaily] = [parseLimit(gpu), parseLimit(pub)]
      if (gpuDaily === undefined || apiDaily === undefined) throw new Error(LIMIT_HINT)
      return api.createMember({ username: username.trim(), name: name.trim(), password, gpuDaily, apiDaily })
    }, { text: `已新增 ${name.trim() || username.trim()}，密码 ${password}`, copy: loginInfo(username.trim(), password) })
    if (made) onClose()
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="mb-4 rounded-xl border border-line bg-sunken/60 p-4">
      <div className="grid gap-3 md:grid-cols-[1fr_1fr_1.5fr]">
        <Field label="登录名"><input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} placeholder="字母或数字，至少 3 位" autoComplete="off" autoCapitalize="none" spellCheck={false} className="field" /></Field>
        <Field label="显示的名字"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="空着就用登录名" autoComplete="off" className="field" /></Field>
        <div>
          <span className="mb-1 block text-xs font-medium text-ink-2">密码</span>
          <PasswordInput value={password} onChange={setPassword} label="新成员的密码" />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Field label="共享显卡每天几张"><input value={gpu} onChange={(e) => setGpu(e.target.value)} inputMode="numeric" placeholder="不限" className="field !w-28" /></Field>
        <Field label="公益接口每天几张"><input value={pub} onChange={(e) => setPub(e.target.value)} inputMode="numeric" placeholder="不限" className="field !w-28" /></Field>
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={onClose} className="btn">取消</button>
          <button disabled={busy || !username.trim() || !password} className="btn-primary disabled:opacity-50">{busy && <LoaderCircle size={14} className="animate-spin" />}新增</button>
        </div>
      </div>
    </form>
  )
}

function PanelBody({ member: m, panel, act, busy, onClose }: { member: Member; panel: Panel; act: Act; busy: boolean; onClose: () => void }) {
  const [text, setText] = useState(panel === 'name' ? m.name : panel === 'password' ? randomPassword() : '')
  const run = {
    name: () => act(() => api.updateMember(m.id, { name: text.trim() }), { text: `已改名为 ${text.trim()}` }),
    password: () => act(() => api.updateMember(m.id, { password: text }), { text: `${m.name} 的新密码是 ${text}，原来的登录已经退出`, copy: loginInfo(m.username, text) }),
    delete: () => act(() => api.deleteMember(m.id), { text: `已删除 ${m.name}，作品还留着` }),
    purge: () => act(() => api.purgeMember(m.id), { text: `已清除 ${m.name} 的作品` }),
  }[panel]
  const danger = panel === 'delete' || panel === 'purge'
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void run()
      }}
      className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-sunken p-3"
    >
      {panel === 'name' && <input autoFocus value={text} maxLength={40} onChange={(e) => setText(e.target.value)} aria-label="新名字" className="field !w-56" />}
      {panel === 'password' && <PasswordInput value={text} onChange={setText} label="新密码" />}
      {panel === 'delete' && <p className="min-w-0 flex-1">删除后 {m.name} 马上不能登录，没画完的图会取消。画布和作品先留着，要清除得再点一次。</p>}
      {panel === 'purge' && <p className="min-w-0 flex-1">{m.name} 的 {m.canvases} 个画布、{m.images} 张成图和上传的图会永久删除，不能找回。</p>}
      <span className="ml-auto flex gap-2">
        <button type="button" autoFocus={danger} onClick={onClose} className="btn">取消</button>
        <button disabled={busy || (!danger && !text.trim())} className={cx('disabled:opacity-50', danger ? 'btn !border-transparent !bg-seal !text-white' : 'btn-primary')}>
          {busy && <LoaderCircle size={14} className="animate-spin" />}
          {{ name: '保存', password: '重置密码', delete: '删除账号', purge: '永久清除' }[panel]}
        </button>
      </span>
    </form>
  )
}

function MemberRow({ member: m, panel, setPanel, act, busy }: { member: Member; panel: Panel | null; setPanel: (p: Panel | null) => void; act: Act; busy: boolean }) {
  const limit = (key: 'gpuDaily' | 'apiDaily') => (text: string) =>
    act(() => {
      const value = parseLimit(text)
      if (value === undefined) throw new Error(LIMIT_HINT)
      return api.updateMember(m.id, { [key]: value })
    }, { text: `${m.name} 的限额已保存` })
  const button = (label: string, run: () => void) => <button key={label} disabled={busy} onClick={run} aria-label={`${label} ${m.name}`} className="btn-quiet !h-7 !px-1.5">{label}</button>
  const open = (label: string, what: Panel) => button(label, () => setPanel(panel === what ? null : what))
  const status = (label: string, to: 'active' | 'disabled', done: string) => button(label, () => void act(() => api.updateMember(m.id, { status: to }), { text: done }))
  const deleted = m.status === 'deleted'
  const cell = (today: number, key: 'gpuDaily' | 'apiDaily', name: string) => (
    <td className="px-2 py-2">
      {deleted ? <span className="text-ink-3">—</span> : (
        <span className="flex items-center gap-1.5 whitespace-nowrap text-ink-2">
          <span className="min-w-6 text-right tabular-nums">{today}</span>/
          <NumberBox value={m[key]} onSave={limit(key)} label={`${m.name} 每天${name}张数`} placeholder="不限" className="!w-16" />
        </span>
      )}
    </td>
  )
  return (
    <>
      <tr data-testid="member" data-status={m.status} className="border-t border-line">
        <td className="py-2 pr-2">
          <p className="flex items-center gap-1.5 whitespace-nowrap font-medium">
            <span className="max-w-40 truncate">{m.name}</span>
            {m.role === 'admin' && <span className="rounded bg-accent-soft px-1.5 text-xs text-accent">管理员</span>}
            {m.status === 'disabled' && <span className="rounded bg-hover px-1.5 text-xs text-ink-2">已停用</span>}
          </p>
          <p className="whitespace-nowrap text-xs text-ink-3">{m.username}，{m.lastLoginAt ? `${timeAgo(m.lastLoginAt)}登录` : '还没登录过'}</p>
        </td>
        {cell(m.gpuToday, 'gpuDaily', '共享显卡')}
        {cell(m.apiToday, 'apiDaily', '公益接口')}
        <td className="px-2 py-2 text-right tabular-nums text-ink-2">{m.canvases}</td>
        <td className="px-2 py-2 text-right tabular-nums text-ink-2">{m.images}</td>
        <td className="whitespace-nowrap py-2 pl-2 text-right">
          {deleted
            ? [status('恢复', 'active', `已恢复 ${m.name}，可以用原来的密码登录`), open('清除作品', 'purge')]
            : [
                open('改名', 'name'),
                ...(m.role === 'admin' ? [] : [
                  open('重置密码', 'password'),
                  m.status === 'active' ? status('停用', 'disabled', `已停用 ${m.name}，作品都还在`) : status('启用', 'active', `已启用 ${m.name}`),
                  open('删除', 'delete'),
                ]),
              ]}
        </td>
      </tr>
      {panel && <tr><td colSpan={6}><PanelBody key={panel} member={m} panel={panel} act={act} busy={busy} onClose={() => setPanel(null)} /></td></tr>}
    </>
  )
}

const HEAD = [['成员', 'text-left'], ['共享显卡 今天 / 每天', 'px-2 text-left'], ['公益接口 今天 / 每天', 'px-2 text-left'], ['画布', 'px-2 text-right'], ['成图', 'px-2 text-right'], ['', '']]

/** 只看得到数量和用量，看不到别人的画布和图片 */
export function MembersDialog() {
  const [book, setBook] = useState<MemberBook | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [panel, setPanel] = useState<{ id: string; what: Panel } | null>(null)

  const load = async () => {
    try {
      setBook(await api.members())
      setError(null)
    } catch (err) {
      setError(reasonOf(err))
    }
  }
  useEffect(() => void load(), [])

  const act: Act = async (run, done) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      setBook(await run())
      setNotice(done ?? null)
      setPanel(null)
      return true
    } catch (err) {
      setError(reasonOf(err))
      // 请求发出去了才可能办成一半，以服务器上的为准
      if (err instanceof ApiError) await api.members().then(setBook, () => {})
      return false
    } finally {
      setBusy(false)
    }
  }

  const rows = (list: Member[]) => list.map((m) => (
    <MemberRow key={m.id} member={m} act={act} busy={busy} panel={panel?.id === m.id ? panel.what : null} setPanel={(what) => setPanel(what && { id: m.id, what })} />
  ))
  const gone = book?.members.filter((m) => m.status === 'deleted') ?? []

  return (
    <Dialog title="账号管理" onClose={closeDialog} width={920}>
      <div className="min-h-0 overflow-y-auto px-6 pb-6">
        <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2">
          {book?.monthly && (
            <span className="flex items-center gap-1.5 text-ink-2">
              显卡本月已用 <b className="tabular-nums text-ink">{Math.round(book.monthly.used * 10) / 10}</b> /
              <NumberBox value={book.monthly.limit} label="每月总额度" className="!w-20" onSave={(text) => act(() => {
                if (!/^[1-9]\d{0,4}$/.test(text.trim())) throw new Error('每月总额度请填 1 到 10000 的整数')
                return api.setMonthly(Number(text))
              }, { text: '每月总额度已保存' })} />
              CU，用完当月不再开机
            </span>
          )}
          {book && !book.monthly && <span className="text-ink-3">暂时读不到显卡本月用量</span>}
          {book && !adding && <button onClick={() => (setAdding(true), setPanel(null))} className="btn-primary ml-auto"><Plus size={15} />新增成员</button>}
        </div>
        {adding && <NewMember act={act} busy={busy} onClose={() => setAdding(false)} />}
        {error && <p role="alert" className="mb-3 break-words text-danger">{error}</p>}
        {notice && (
          <p role="status" className="mb-3 flex flex-wrap items-center gap-2 text-live">
            {notice.text}
            {notice.copy && <button className="btn !h-7" onClick={() => void navigator.clipboard.writeText(notice.copy!).then(() => setNotice({ text: '已复制，可以发给对方了' }), () => setNotice({ text: `${notice.text}（浏览器不让复制，请手动选中）` }))}>复制登录信息</button>}
          </p>
        )}
        {!book && !error && <p role="status" className="flex items-center gap-2 py-6 text-ink-2"><LoaderCircle size={14} className="animate-spin" />正在读取成员</p>}
        {!book && error && <button onClick={() => void load()} className="btn">再试一次</button>}
        {book && (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr className="text-xs text-ink-3">{HEAD.map(([text, cls]) => <th key={text} className={cx('whitespace-nowrap pb-1.5 font-medium', cls)}>{text}</th>)}</tr></thead>
              <tbody>{rows(book.members.filter((m) => m.status !== 'deleted'))}</tbody>
              {gone.length > 0 && <tbody><tr><th colSpan={6} className="pb-1.5 pt-6 text-left text-xs font-medium text-ink-3">已删除，作品还留着</th></tr>{rows(gone)}</tbody>}
            </table>
            <p className="mt-4 text-xs text-ink-3">限额空着表示不限，填 0 表示不开放，北京时间 0 点重新计算。没画成和取消的不算，成员自己配置的接口不受限制。</p>
          </div>
        )}
      </div>
    </Dialog>
  )
}
