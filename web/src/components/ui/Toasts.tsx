import { useLayoutEffect, useRef } from 'react'
import { dismissToast } from '../../store/ui'
import { useStudio } from '../../store/studio'

/** 提示贴着顶栏往下排：先来的在上面，走掉一条，下面的依次补上来 */
export function Toasts() {
  const toasts = useStudio((s) => s.toasts)
  const list = useRef<HTMLDivElement>(null)
  const tops = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const now = new Map<string, number>()
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const el of list.current!.children as Iterable<HTMLElement>) {
      const id = el.dataset.id!
      const old = tops.current.get(id)
      now.set(id, el.offsetTop)
      if (!still && old !== undefined && old !== el.offsetTop) el.animate([{ transform: `translateY(${old - el.offsetTop}px)` }, { transform: 'none' }], { duration: 200, easing: 'ease-out' })
    }
    tops.current = now
  }, [toasts])
  return (
    <div ref={list} data-testid="toasts" aria-live="polite" className="pointer-events-none absolute inset-x-0 top-3 z-40 flex flex-col items-center gap-2 px-4">
      {toasts.map((t) => (
        <div key={t.id} data-id={t.id} className="anim-rise flex max-w-full items-center gap-3 rounded-xl border border-line bg-raised py-2 pl-4 pr-2 text-[13px] shadow-float">
          <span className="min-w-0 py-0.5 pr-2">{t.text}</span>
          {t.action && (
            <button
              className="pointer-events-auto shrink-0 rounded-md px-2.5 py-1 font-semibold text-accent transition-colors hover:bg-accent-soft"
              onClick={() => {
                t.action!.run()
                dismissToast(t.id)
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
