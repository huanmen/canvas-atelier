import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

/** 基于原生 <dialog>：自带焦点圈定、Esc 关闭 */
export function Dialog({ title, onClose, children, width = 520, bare }: { title: string; onClose: () => void; children: ReactNode; width?: number; bare?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    if (!el.open) el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onPointerDown={(e) => e.target === ref.current && onClose()}
      className="anim-rise max-h-[calc(100dvh-32px)] max-w-[calc(100vw-32px)] overflow-hidden rounded-2xl border border-line bg-panel text-ink shadow-float"
      style={{ width }}
    >
      <div className="relative flex max-h-[calc(100dvh-34px)] flex-col">
        {!bare && (
          <header className="flex items-center justify-between px-6 pb-3 pt-5">
            <h2 className="font-title text-xl leading-tight">{title}</h2>
          </header>
        )}
        <button onClick={onClose} aria-label="关闭" className="btn-quiet absolute right-4 top-4 z-10 size-8 !px-0">
          <X size={17} />
        </button>
        {children}
      </div>
    </dialog>
  )
}
