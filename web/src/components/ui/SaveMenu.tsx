import { Download } from 'lucide-react'
import type { ReactNode } from 'react'
import { SAVE_AS } from '../../lib/files'
import { saveImage } from '../../store/ui'
import { MenuItem, Popover } from './Popover'

/** 下载：点开选格式 */
export function SaveMenu({ url, name, className, rootClassName, children = '下载', label = '下载', up, align }: { url: string; name: string; className: string; rootClassName?: string; children?: ReactNode; label?: string; up?: boolean; align?: 'left' | 'right' }) {
  return (
    <Popover
      label="选择图片格式" up={up} align={align} rootClassName={rootClassName} className="w-52"
      trigger={({ open, toggle }) => (
        <button onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-label={label} title="下载，可以选格式" className={className}>
          <Download size={14} />
          {children}
        </button>
      )}
    >
      {(close) => SAVE_AS.map((f) => <MenuItem key={f.value} hint={f.hint} onClick={() => (close(), void saveImage(url, name, f.value))}>{f.label}</MenuItem>)}
    </Popover>
  )
}
