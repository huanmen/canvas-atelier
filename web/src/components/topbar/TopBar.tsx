import { ArrowLeft, CircleAlert, ImageDown, Images, Moon, RotateCw, Sun, Workflow } from 'lucide-react'
import { cx } from '../../lib/format'
import { isAdmin, useStudio } from '../../store/studio'
import { flush } from '../../store/sync'
import { bringImages, closeEditor, openEditor } from '../../store/editor'
import { toggleTheme } from '../../store/ui'
import { CanvasMenu } from './CanvasMenu'
import { EditorMenu } from './EditorMenu'
import { GpuPill } from './GpuPill'
import { UserMenu } from './UserMenu'

export function TopBar() {
  const theme = useStudio((s) => s.theme)
  const worksOpen = useStudio((s) => s.worksOpen)
  const admin = useStudio(isAdmin)
  const saveError = useStudio((s) => s.saveError)
  const editor = useStudio((s) => s.editor)

  return (
    <header className="relative z-40 grid h-[52px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-line bg-panel px-3">
      <div className="flex min-w-0 items-center gap-1">
        <div className="mr-1 flex items-center gap-2 pl-1">
          <img src="./favicon.svg" alt="" className="size-[22px]" />
          <span className="font-title text-[19px] leading-none max-xl:hidden">画布工坊</span>
        </div>
        {editor.open ? (
          <>
            <span className="truncate px-2 font-semibold max-lg:hidden">高级节点编辑器</span>
            <EditorMenu />
          </>
        ) : (
          <>
            <CanvasMenu />
            <button onClick={() => useStudio.setState({ worksOpen: !worksOpen })} aria-pressed={worksOpen} aria-label="我的作品" className={cx('btn-quiet', worksOpen && 'bg-accent-soft !text-accent')}>
              <Images size={16} />
              <span className="max-lg:hidden">我的作品</span>
            </button>
          </>
        )}
        {saveError && (
          <button onClick={() => void flush()} title={`${saveError}。会自动重试，点一下立刻重试`} className="btn-quiet !text-danger">
            <CircleAlert size={15} />
            <span className="max-lg:sr-only">改动没保存</span>
          </button>
        )}
      </div>

      <GpuPill />

      <div className="flex min-w-0 items-center justify-end gap-1.5">
        {/* 朋友账号下不渲染，而不是只做视觉隐藏。真正的权限由服务器校验 */}
        {admin && (
          <>
            {editor.open && editor.images.length > 0 && (
              <button onClick={bringImages} title="把在编辑器里画好的图放到画布上，当参考图用" className="btn-primary h-8 !px-2.5">
                <ImageDown size={15} />
                把 {editor.images.length} 张图放到画布
              </button>
            )}
            {editor.open && editor.phase === 'ready' && (
              <button onClick={() => void openEditor(true)} aria-label="重新打开编辑器" title="重新打开编辑器，里面没保存的改动会丢" className="btn-quiet size-8 !px-0">
                <RotateCw size={15} />
              </button>
            )}
            <button onClick={() => (editor.open ? closeEditor() : void openEditor())} aria-label={editor.open ? '返回画布' : '高级节点编辑器'} title={editor.open ? '编辑器会留在后台，随时可以切回来' : '免重复登录，切换到专业节点工作流'} className="btn h-8 !px-2.5">
              {editor.open ? <ArrowLeft size={15} className="text-accent" /> : <Workflow size={15} className="text-accent" />}
              <span className={cx(!editor.open && 'max-xl:hidden')}>{editor.open ? '返回画布' : '高级节点编辑器'}</span>
            </button>
          </>
        )}
        <button onClick={toggleTheme} aria-label={theme === 'dark' ? '切换到浅色' : '切换到深色'} title={theme === 'dark' ? '切换到浅色' : '切换到深色'} className="btn-quiet size-8 !px-0">
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
        </button>
        <UserMenu />
      </div>
    </header>
  )
}
