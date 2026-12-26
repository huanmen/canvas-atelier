import { useEffect, useState } from 'react'
import { artKey, loadArt, peekArt } from '../../art'
import { smallOf, viewOf } from '../../lib/files'
import { cx } from '../../lib/format'
import type { ImageSource } from '../../types'

interface Props {
  source: ImageSource
  alt: string
  thumb?: boolean
  className?: string
  style?: React.CSSProperties
  /** 图片取不到时改画这张 */
  onLoad?: () => void
  backup?: Extract<ImageSource, { kind: 'art' }>['art']
}

/** 统一的图片出口：服务器上的图直接显示，内置示意图按配方现画 */
export function Art({ source, alt, thumb = false, className, style, backup, onLoad }: Props) {
  const key = source.kind === 'art' ? artKey(source.art) : ''
  const [drawn, setDrawn] = useState<{ key: string; url: string } | null>(null)
  const [broken, setBroken] = useState('')
  const [shown, setShown] = useState('')
  const [plain, setPlain] = useState('')
  const ready = source.kind === 'upload' ? source.dataUrl : source.kind === 'remote' ? source.url : (peekArt(source.art, thumb) ?? (drawn?.key === key ? drawn.url : undefined))

  useEffect(() => {
    if (source.kind !== 'art' || ready) return
    let alive = true
    loadArt(source.art, thumb).then((url) => alive && setDrawn({ key, url }), () => {})
    return () => {
      alive = false
    }
    // key 已经完整描述了 source.art
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, thumb, ready])

  if (ready && broken === ready)
    return backup ? <Art source={{ kind: 'art', art: backup }} alt={alt} thumb={thumb} className={className} style={style} /> : (
      <div role="img" aria-label={`${alt}（图片没有加载出来）`} className={cx(className, 'flex min-h-14 items-center justify-center bg-hover p-1 text-center text-xs text-ink-3')} style={style}>
        图片没有加载出来
      </div>
    )
  // 预览或小图取不到时退回原图；预览还在路上时先垫小图
  const src = ready && plain !== ready ? (thumb ? smallOf(ready) : viewOf(ready)) : ready
  const under = ready && src !== ready && !thumb && shown !== src && smallOf(ready) !== src ? smallOf(ready) : ''
  return ready ? (
    <img
      src={src}
      alt={alt}
      draggable={false}
      onLoad={() => (setShown(src!), onLoad?.())}
      onError={() => (src === ready ? setBroken(ready) : setPlain(ready))}
      className={className}
      style={under ? { ...style, background: `url("${under}") center / ${className?.includes('object-cover') ? 'cover' : 'contain'} no-repeat` } : style}
    />
  ) : (
    <div role="img" aria-label={alt} className={className} style={{ ...style, background: 'var(--hover)' }} />
  )
}
