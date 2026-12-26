export function timeAgo(t: number) {
  const m = Math.floor((Date.now() - t) / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  return h < 48 ? '昨天' : `${Math.floor(h / 24)} 天前`
}

export const uid = () => Math.random().toString(36).slice(2, 10)
export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')
