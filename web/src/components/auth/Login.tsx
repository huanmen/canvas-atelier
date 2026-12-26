import { CircleAlert, LoaderCircle } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { reasonOf } from '../../lib/http'
import { signIn, start } from '../../store/auth'
import { useStudio } from '../../store/studio'

function Gate({ children }: { children: ReactNode }) {
  return (
    <main className="flex h-full items-center justify-center overflow-y-auto bg-canvas p-4" style={{ backgroundImage: 'radial-gradient(circle, var(--dot) 1.1px, transparent 1.3px)', backgroundSize: '24px 24px' }}>
      <div className="w-[340px] max-w-full rounded-2xl border border-line bg-panel p-6 shadow-card">
        <div className="mb-5 flex items-center gap-2">
          <img src="./favicon.svg" alt="" className="size-[22px]" />
          <h1 className="font-title text-xl leading-none">画布工坊</h1>
        </div>
        {children}
      </div>
    </main>
  )
}

function Reason({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-danger">
      <CircleAlert size={14} className="mt-[3px] shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}

export function Login() {
  const notice = useStudio((s) => s.notice)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reason = error ?? notice

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await signIn(username.trim(), password)
    } catch (err) {
      setError(reasonOf(err))
      setBusy(false)
    }
  }

  return (
    <Gate>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-2">用户名</span>
          <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} className="field" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-2">密码</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" className="field" />
        </label>
        {reason && <Reason>{reason}</Reason>}
        <button disabled={busy || !username.trim() || !password} className="btn-primary w-full disabled:opacity-50">
          {busy && <LoaderCircle size={14} className="animate-spin" />}
          {busy ? '正在登录' : '登录'}
        </button>
      </form>
    </Gate>
  )
}

export function Checking() {
  return (
    <Gate>
      <p role="status" className="flex items-center gap-2 text-ink-2">
        <LoaderCircle size={14} className="animate-spin" />
        正在打开画布
      </p>
    </Gate>
  )
}

/** 服务器读不到时停在这里说明原因，不拿示例内容顶替 */
export function StartFailed() {
  const notice = useStudio((s) => s.notice)
  return (
    <Gate>
      <h2 className="mb-2 font-semibold">画布没有打开</h2>
      <Reason>{notice}</Reason>
      <button onClick={() => void start()} className="btn-primary mt-4 w-full">再试一次</button>
    </Gate>
  )
}
