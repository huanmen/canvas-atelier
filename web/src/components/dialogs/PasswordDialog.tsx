import { LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { reasonOf } from '../../lib/http'
import { changePassword } from '../../store/auth'
import { closeDialog } from '../../store/ui'
import { Dialog } from '../ui/Dialog'

export function PasswordDialog() {
  const [now, setNow] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    if ([...next].length < 8) return setError('新密码至少 8 位')
    if (next !== again) return setError('两次填的新密码不一样')
    setBusy(true)
    setError(null)
    try {
      await changePassword(now, next)
    } catch (err) {
      setError(reasonOf(err))
      setBusy(false)
    }
  }
  const field = (label: string, value: string, set: (v: string) => void, autoComplete: string) => (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-ink-2">{label}</span>
      <input type="password" autoFocus={value === now && autoComplete === 'current-password'} value={value} onChange={(e) => set(e.target.value)} autoComplete={autoComplete} className="field" />
    </label>
  )
  return (
    <Dialog title="修改密码" onClose={closeDialog} width={380}>
      <form
        className="space-y-3 px-6 pb-6"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {field('当前密码', now, setNow, 'current-password')}
        {field('新密码', next, setNext, 'new-password')}
        {field('再填一次新密码', again, setAgain, 'new-password')}
        {error && <p role="alert" className="text-danger">{error}</p>}
        <p className="text-xs text-ink-3">改好后所有设备都会退出，要用新密码重新登录。</p>
        <button disabled={busy || !now || !next || !again} className="btn-primary w-full disabled:opacity-50">{busy && <LoaderCircle size={14} className="animate-spin" />}修改密码</button>
      </form>
    </Dialog>
  )
}
