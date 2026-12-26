import { useEffect, useState } from 'react'
import { cx } from '../../lib/format'
import { EDITOR_CLOSED, useStudio, type EditorState } from '../../store/studio'
import { closeEditor, editorFrame, editorLoaded, listenEditor, openEditor, tellTheme } from '../../store/editor'

const SLOW = 30_000
const STEP = { '': '正在载入编辑器', code: '正在下载编辑器程序，第一次打开要久一些', nodes: '正在读取节点清单', graph: '正在画出节点图' }

/** 过渡画面里的小示意：几个节点依次连起来 */
function NodesSketch() {
  const box = 'fill-panel stroke-line-strong'
  return (
    <svg viewBox="0 0 260 120" aria-hidden className="w-[260px]">
      <g fill="none" stroke="var(--accent)" strokeWidth="2" className="anim-flow">
        <path d="M70 32C98 32 86 60 112 60" />
        <path d="M70 90C98 90 86 60 112 60" />
        <path d="M168 60H200" />
      </g>
      {[[14, 14, 56, 36], [14, 72, 56, 36], [112, 36, 56, 48], [200, 36, 48, 48]].map(([x, y, w, h]) => (
        <g key={`${x}-${y}`}>
          <rect x={x} y={y} width={w} height={h} rx="7" strokeWidth="1.5" className={box} />
          <rect x={x + 8} y={y + 9} width={w * 0.45} height="4" rx="2" className="fill-line-strong" />
          <rect x={x + 8} y={y + 18} width={w - 16} height="4" rx="2" className="fill-line" />
        </g>
      ))}
    </svg>
  )
}

function Cover({ phase, error, step }: Pick<EditorState, 'phase' | 'error' | 'step'>) {
  const [slow, setSlow] = useState(false)
  const waiting = phase === 'handoff' || phase === 'loading'
  useEffect(() => {
    setSlow(false)
    if (!waiting) return
    const id = setTimeout(() => setSlow(true), SLOW)
    return () => clearTimeout(id)
  }, [waiting])

  return (
    <div
      data-testid="editor-cover"
      aria-hidden={phase === 'ready'}
      className={cx('absolute inset-0 flex flex-col items-center justify-center gap-5 bg-canvas text-center transition-[opacity,visibility] duration-500', phase === 'ready' && 'invisible opacity-0')}
      style={{ backgroundImage: 'radial-gradient(circle, var(--dot) 1.1px, transparent 1.3px)', backgroundSize: '24px 24px' }}
    >
      {phase === 'failed' ? (
        <div role="alert" className="max-w-sm px-6">
          <p className="text-lg font-semibold">节点编辑器没有打开</p>
          <p className="mt-1 break-words text-ink-2">{error}</p>
          <div className="mt-5 flex justify-center gap-2">
            <button onClick={closeEditor} className="btn">先回画布</button>
            <button onClick={() => void openEditor(true)} className="btn-primary">再试一次</button>
          </div>
        </div>
      ) : (
        <>
          <NodesSketch />
          <div role="status">
            <p className="text-lg font-semibold">正在打开节点编辑器</p>
            <p className="mt-1 text-ink-2">{phase === 'handoff' ? '正在确认身份' : STEP[step]}</p>
            {slow && <p className="mt-1 text-xs text-ink-3">比平时久一些。可以先回画布，编辑器会在后台接着打开</p>}
          </div>
          {slow && (
            <div className="flex gap-2">
              <button onClick={closeEditor} className="btn">先回画布</button>
              <button onClick={() => void openEditor(true)} className="btn">重新打开</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** 高级节点编辑器：盖在画布上面切换。返回画布只是移开，编辑器还在，切回来不用重新载入 */
export function EditorView() {
  const { open, phase, error, step, run } = useStudio((s) => s.editor)
  const theme = useStudio((s) => s.theme)

  useEffect(listenEditor, [])
  useEffect(() => void tellTheme(), [theme])

  // 退出登录后框架就没了，下次要重新取跳转码
  useEffect(() => () => useStudio.setState({ editor: EDITOR_CLOSED }), [])

  return (
    <section
      aria-label="高级节点编辑器"
      data-testid="editor"
      data-phase={phase}
      inert={!open}
      className={cx('absolute inset-0 z-[35] overflow-hidden bg-canvas transition-[opacity,transform,visibility] duration-300 ease-out', open ? 'visible opacity-100' : 'invisible translate-x-10 opacity-0')}
    >
      {phase !== 'idle' && phase !== 'failed' && (
        <iframe
          key={run}
          name={editorFrame(run)}
          title="高级节点编辑器"
          allow="clipboard-read; clipboard-write; fullscreen"
          // 框架刚建好时的空白页也会触发一次，那时还没提交跳转码
          onLoad={() => editorLoaded(run)}
          className="size-full border-0"
        />
      )}
      {phase !== 'idle' && <Cover phase={phase} error={error} step={step} />}
    </section>
  )
}
