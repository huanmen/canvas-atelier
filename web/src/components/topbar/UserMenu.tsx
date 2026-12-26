import { KeyRound, LockKeyhole, LogOut, Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import * as api from '../../lib/api'
import { signOut } from '../../store/auth'
import { isAdmin, useStudio } from '../../store/studio'
import { openDialog, openSettings } from '../../store/ui'
import type { Quota } from '../../types'
import { MenuItem, Popover } from '../ui/Popover'

const left = ({ used, limit }: Quota) => (limit === null ? `${used} 张，不限` : limit === 0 ? '未开放' : `${used} / ${limit} 张`)

/** 打开菜单时读一次；读不到就不显示 */
function Today() {
  const [quota, setQuota] = useState<Awaited<ReturnType<typeof api.quota>> | null>(null)
  useEffect(() => {
    let on = true
    api.quota().then((q) => on && setQuota(q), () => {})
    return () => void (on = false)
  }, [])
  if (!quota) return null
  return (
    <dl data-testid="quota" className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 text-xs text-ink-2">
      <dt>今天共享显卡</dt><dd className="text-right tabular-nums">{left(quota.gpu)}</dd>
      <dt>今天公益接口</dt><dd className="text-right tabular-nums">{left(quota.api)}</dd>
    </dl>
  )
}

export function UserMenu() {
  const user = useStudio((s) => s.user)
  const admin = useStudio(isAdmin)
  if (!user) return null
  return (
    <Popover
      label="账号菜单"
      align="right"
      className="w-60"
      trigger={({ open, toggle }) => (
        <button onClick={toggle} aria-expanded={open} aria-label={`账号：${user.name}`} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[13px] font-semibold text-accent">
          {[...user.name][0].toUpperCase()}
        </button>
      )}
    >
      {(close) => {
        const go = (fn: () => void) => () => {
          close()
          fn()
        }
        return (
          <>
            <div className="px-2.5 pb-2.5 pt-1.5">
              <p className="truncate font-semibold">{user.name}</p>
              <p className="text-xs text-ink-3">{admin ? '管理员' : '画布、作品和主题只属于你自己'}</p>
              <Today />
            </div>
            <div className="mb-1.5 border-t border-line" />
            {admin && <MenuItem icon={<Users size={15} className="text-ink-3" />} onClick={go(() => openDialog({ kind: 'members' }))}>账号管理</MenuItem>}
            <MenuItem icon={<KeyRound size={15} className="text-ink-3" />} onClick={go(() => openSettings())}>模型接口设置</MenuItem>
            <MenuItem icon={<LockKeyhole size={15} className="text-ink-3" />} onClick={go(() => openDialog({ kind: 'password' }))}>修改密码</MenuItem>
            <div className="my-1.5 border-t border-line" />
            <MenuItem icon={<LogOut size={15} className="text-ink-3" />} onClick={go(() => void signOut())}>退出登录</MenuItem>
          </>
        )
      }}
    </Popover>
  )
}
