/** 画好后弹系统通知。要用户自己打开，浏览器还会再问一次；开关只管这台电脑 */
const KEY = 'canvas_notify'

/** none：这个浏览器不支持（手机上也不提供）；blocked：被浏览器设置拦住了 */
export type NotifyState = 'none' | 'off' | 'on' | 'blocked'

export function notifyState(): NotifyState {
  if (typeof Notification === 'undefined' || !window.isSecureContext || matchMedia('(pointer: coarse)').matches) return 'none'
  if (Notification.permission === 'denied') return 'blocked'
  return Notification.permission === 'granted' && localStorage.getItem(KEY) === '1' ? 'on' : 'off'
}

/** 必须由点击触发，否则浏览器不弹询问 */
export async function setNotify(on: boolean): Promise<NotifyState> {
  if (on && Notification.permission === 'default') await Notification.requestPermission()
  if (on && Notification.permission === 'granted') localStorage.setItem(KEY, '1')
  else localStorage.removeItem(KEY)
  return notifyState()
}

/** 正看着页面时不弹，页面里已经有提示 */
export function notify(title: string, run?: () => void) {
  if (notifyState() !== 'on' || (!document.hidden && document.hasFocus())) return
  try {
    const n = new Notification(title, { body: '画布工坊', icon: './favicon.svg' })
    n.onclick = () => {
      window.focus()
      run?.()
      n.close()
    }
  } catch {
    // 个别系统不让网页直接弹，页面里的提示照常
  }
}
