import { useEffect } from 'react'
import { Checking, Login, StartFailed } from './components/auth/Login'
import { Stage } from './components/canvas/Stage'
import { Dialogs } from './components/dialogs/Dialogs'
import { EditorView } from './components/editor/EditorView'
import { LeftPanel } from './components/left/LeftPanel'
import { RightPanel } from './components/right/RightPanel'
import { TopBar } from './components/topbar/TopBar'
import { Toasts } from './components/ui/Toasts'
import { WorksDrawer } from './components/works/WorksDrawer'
import { cx } from './lib/format'
import { isAdmin, useStudio } from './store/studio'

function Workspace() {
  const userId = useStudio((s) => s.userId)
  const worksOpen = useStudio((s) => s.worksOpen)
  const admin = useStudio(isAdmin)
  const editing = useStudio((s) => s.editor.open)
  return (
    <div className="flex h-full flex-col">
      <TopBar />
      {/* 画布铺满整个工作区，两侧面板浮在上面：开合面板时画面不会跳动 */}
      <main className="relative min-h-0 flex-1 overflow-hidden">
        <div inert={editing} className={cx('absolute inset-0 transition-[opacity,scale] duration-300 ease-out', editing && 'scale-[.97] opacity-0')}>
          <Stage key={userId} />
          <LeftPanel />
          <RightPanel key={`r-${userId}`} />
          {worksOpen && <WorksDrawer />}
        </div>
        {admin && <EditorView />}
        <Toasts />
      </main>
      <Dialogs />
    </div>
  )
}

export function App() {
  const theme = useStudio((s) => s.theme)
  const phase = useStudio((s) => s.phase)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  if (phase === 'ready') return <Workspace />
  return phase === 'checking' ? <Checking /> : phase === 'failed' ? <StartFailed /> : <Login />
}
