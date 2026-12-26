/** 请求底层：只走同源路径、带登录 Cookie，把各种失败统一换成能直接给用户看的中文 */
export type Json = Record<string, unknown>

export class ApiError extends Error {
  /** HTTP 状态码；连不上或超时为 0 */
  readonly status: number
  /** 服务器给的错误编号，没有时为空 */
  readonly code: string
  constructor(message: string, status = 0, code = '') {
    super(message)
    this.status = status
    this.code = code
  }
}

/** 界面上显示的失败原因。浏览器自己抛的英文错误不直接给用户看 */
export const reasonOf = (err: unknown) => (err instanceof Error && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '出了点问题，请再试一次')

let onUnauthorized: () => void = () => {}
/** 任何接口返回 401 都表示登录失效，由登录模块统一处理 */
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn)

export const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})

function messageIn(json: Json) {
  const error = json.error
  // 登录服务把原因放在 msg 里
  const message = obj(error).message ?? (typeof error === 'string' ? error : (json.message ?? json.msg))
  return typeof message === 'string' ? message.trim() : ''
}

function fallback(status: number, path: string) {
  if (status === 401) return '还没有登录，或者登录已过期'
  if (status === 403) return '当前账号没有权限做这个操作'
  if (status === 404 || status === 405) return `接口不存在（${path} 返回 ${status}），画布服务可能还没有启动`
  if (status === 413) return '内容太大，服务器没有收下'
  if (status === 429) return '操作太频繁，请稍等一会儿再试'
  return status >= 500 ? `服务器出错了（${path} 返回 ${status}）` : `请求没有成功（${path} 返回 ${status}）`
}

export interface RequestOptions {
  /** 毫秒 */
  timeout?: number
  signal?: AbortSignal
  /** 页面关闭时仍然发完 */
  keepalive?: boolean
  /** 401 只当普通失败：登录时密码不对、启动时查询登录状态 */
  quiet401?: boolean
}

export async function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, { timeout = 30_000, signal, keepalive, quiet401 }: RequestOptions = {}): Promise<Json> {
  const limit = AbortSignal.timeout(timeout)
  let res: Response
  let raw: string
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
      keepalive,
    })
    raw = await res.text()
  } catch (err) {
    // 用户主动取消，交给调用方忽略
    if (signal?.aborted) throw err
    throw new ApiError(limit.aborted ? `等了 ${Math.round(timeout / 1000)} 秒没有回应，请稍后再试` : '连不上服务器，请检查网络，或确认画布服务已经启动')
  }
  let data: unknown
  try {
    data = raw ? JSON.parse(raw) : {}
  } catch {
    // 不是 JSON，下面按状态码说明原因
  }
  if (!res.ok || obj(data).ok === false) {
    if (res.status === 401 && !quiet401) onUnauthorized()
    throw new ApiError(messageIn(obj(data)) || fallback(res.status, path), res.status, String(obj(obj(data).error).code ?? ''))
  }
  // 开发服务器和静态服务器会用网页顶替不存在的接口
  if (data === undefined) throw new ApiError(`服务器返回的不是接口数据（${path}），画布服务可能还没有启动`, res.status)
  return Array.isArray(data) ? { items: data } : obj(data)
}
