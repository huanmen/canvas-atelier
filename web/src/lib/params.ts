/** 生图模型的可调参数。有哪些、能选什么都由服务器决定，这里只负责读懂、取交集和核对取值 */
import type { ModelParam, ParamValue, ParamValues } from '../types'
import { obj } from './http'

/** 服务器没给中文名时，常见参数和取值怎么显示。只管显示，不会凭它多出参数 */
const NAMES: Record<string, string> = {
  quality: '画质', size: '尺寸', resolution: '分辨率', style: '风格', background: '背景', output_format: '图片格式', moderation: '审核强度', seed: '随机种子', steps: '步数',
}
const VALUES: Record<string, string> = {
  auto: '自动', low: '低', medium: '中', high: '高', standard: '标准', hd: '高清', vivid: '鲜明', natural: '自然', transparent: '透明', opaque: '不透明',
}
const read = (dict: Record<string, string>, key: string) => (Object.hasOwn(dict, key) ? dict[key] : key)

const isValue = (v: unknown): v is ParamValue => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function toParam(raw: unknown, name = ''): ModelParam[] {
  const o = Array.isArray(raw) ? { options: raw } : obj(raw)
  const key = text(o.key) || text(o.name) || text(o.id) || name
  if (!key) return []
  const label = text(o.label) || read(NAMES, key)
  const fallback = o.default ?? o.defaultValue
  const list = [o.options, o.values, o.enum].find(Array.isArray) as unknown[] | undefined
  if (list) {
    const options = list.flatMap((x) => {
      const value = isValue(x) ? x : obj(x).value
      return isValue(value) ? [{ value, label: text(obj(x).label) || read(VALUES, String(value)) }] : []
    })
    return options.length ? [{ key, label, type: 'select', options, default: options.find((x) => x.value === fallback)?.value }] : []
  }
  if (o.type === 'boolean') return [{ key, label, type: 'boolean', default: typeof fallback === 'boolean' ? fallback : undefined }]
  if (o.type === 'number' || o.type === 'integer') return [{ key, label, type: 'number', min: num(o.min), max: num(o.max), step: num(o.step) ?? (o.type === 'integer' ? 1 : undefined), default: num(fallback) }]
  // 看不懂的不显示，也不替服务器猜
  return []
}

/** 可以是参数列表，也可以是 { 参数名: 可选值 }。服务器没提到参数时为 undefined */
export function toParams(raw: unknown): ModelParam[] | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const found = Array.isArray(raw) ? raw.flatMap((x) => toParam(x)) : Object.entries(raw).flatMap(([name, x]) => toParam(x, name))
  return [...new Map(found.map((p) => [p.key, p])).values()]
}

function overlap(a: ModelParam, b: ModelParam): ModelParam | null {
  if (a.type === 'select' && b.type === 'select') {
    const options = a.options.filter((x) => b.options.some((y) => y.value === x.value))
    return options.length ? { ...a, options, default: options.find((x) => x.value === a.default)?.value } : null
  }
  if (a.type === 'number' && b.type === 'number') {
    const min = Math.max(a.min ?? -Infinity, b.min ?? -Infinity)
    const max = Math.min(a.max ?? Infinity, b.max ?? Infinity)
    if (min > max) return null
    const inside = a.default !== undefined && a.default >= min && a.default <= max
    return { ...a, min: Number.isFinite(min) ? min : undefined, max: Number.isFinite(max) ? max : undefined, default: inside ? a.default : undefined }
  }
  return a.type === b.type ? a : null
}

/** 同名模型可能轮换到任何一个接口，只留大家都支持的。没说明参数的接口不参与比较 */
export function commonParams(lists: (ModelParam[] | undefined)[]): ModelParam[] | undefined {
  const [first, ...rest] = lists.filter((x) => x !== undefined)
  return rest.reduce<ModelParam[] | undefined>(
    (acc, list) => acc?.flatMap((p) => {
      const other = list.find((x) => x.key === p.key)
      const both = other && overlap(p, other)
      return both ? [both] : []
    }),
    first,
  )
}

/** 这个参数现在取什么值：选过且仍然有效的，否则是服务器给的默认值；都没有就是 undefined */
export function valueOf(param: ModelParam, chosen: ParamValue | undefined): ParamValue | undefined {
  if (param.type === 'select') return param.options.some((x) => x.value === chosen) ? chosen : param.default
  if (param.type === 'boolean') return typeof chosen === 'boolean' ? chosen : param.default
  return typeof chosen === 'number' && Number.isFinite(chosen) ? Math.min(param.max ?? Infinity, Math.max(param.min ?? -Infinity, chosen)) : param.default
}

/** 随生图请求提交的参数。一项都没有时为 undefined，请求里不带这个字段 */
export function paramsToSend(params: ModelParam[] | undefined, chosen: ParamValues | undefined): ParamValues | undefined {
  const out = (params ?? []).flatMap((p) => {
    const value = valueOf(p, chosen?.[p.key])
    return value === undefined ? [] : [[p.key, value] as const]
  })
  return out.length ? Object.fromEntries(out) : undefined
}

/** 从画布里读回选过的参数，类型不对的丢掉 */
export function toParamValues(raw: unknown): ParamValues | undefined {
  const kept = Object.entries(obj(raw)).filter((e): e is [string, ParamValue] => isValue(e[1]))
  return kept.length ? Object.fromEntries(kept) : undefined
}
