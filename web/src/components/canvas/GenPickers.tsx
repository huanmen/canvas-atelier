import { ChevronDown, Cpu, Globe, ImageIcon, Lock } from 'lucide-react'
import type { ReactNode } from 'react'
import { EDIT_PRESETS, RESTYLE_PRESETS } from '../../content/editPresets'
import { LIBRARY, lookOf, templateOf } from '../../content/library'
import { fits, MODE_NAME, SHARED_MODELS, sharedModelOf } from '../../content/sharedModels'
import { STYLES } from '../../content/styles'
import { TOOLS } from '../../content/tools'
import { stylePreview } from '../../content/workflows'
import { cx } from '../../lib/format'
import { downText } from '../../lib/gpu'
import { currentChatModel, enabledModels, imageModelOf, polishModelOf } from '../../lib/models'
import { valueOf } from '../../lib/params'
import { labelOf } from '../../lib/refs'
import { patchNode, pickLook, pickOutside, pickSharedModel, writePrompt } from '../../store/canvas'
import { linkedRefs, usedRefs } from '../../store/jobs'
import { activeCanvas, useStudio } from '../../store/studio'
import { openSettings, saveChatPrefs } from '../../store/ui'
import type { GenNode, ModelParam, ParamValue, Ratio } from '../../types'
import { Art } from '../ui/Art'
import { GenMark } from '../ui/GenMark'
import { MenuHeading, MenuList, MenuOption, ModelList } from '../ui/Picker'
import { MenuItem, Popover } from '../ui/Popover'

const RATIOS: { value: Ratio; w: number; h: number }[] = [
  { value: '1:1', w: 11, h: 11 },
  { value: '3:4', w: 9, h: 12 },
  { value: '2:3', w: 8, h: 12 },
  { value: '9:16', w: 7, h: 13 },
  { value: '4:3', w: 12, h: 9 },
  { value: '3:2', w: 12, h: 8 },
  { value: '16:9', w: 14, h: 8 },
]

/** 自己新建的卡片才能换画风和模板；从工作流、模板放下来的已经定好了 */
export function StylePicker({ node }: { node: GenNode }) {
  const template = templateOf(node.templateId)
  const { name, preview } = lookOf(node)
  return (
    <Popover
      label="选择画风"
      className="max-h-[340px] w-60 overflow-y-auto"
      trigger={({ open, toggle }) => (
        <button onClick={toggle} aria-expanded={open} aria-label={`${preview ? '模板' : '画风'}：${name}`} className="-ml-1 flex h-8 min-w-0 items-center gap-2 rounded-lg px-1 pr-1.5 hover:bg-hover">
          <GenMark of={node} size={22} />
          <span className="truncate text-[14px] font-semibold">{name}</span>
          <ChevronDown size={13} className="shrink-0 text-ink-3" />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuHeading>模板</MenuHeading>
          {LIBRARY.map((t) => (
            <MenuItem
              key={t.id}
              active={!node.gallery?.name && t.id === template?.id}
              icon={<Art source={{ kind: 'remote', url: t.preview }} alt="" className="h-7 w-9 shrink-0 rounded object-cover" />}
              onClick={() => {
                pickLook(node.id, { styleId: t.styleId, templateId: t.id })
                close()
              }}
            >
              {t.name}
            </MenuItem>
          ))}
          <MenuHeading>画风</MenuHeading>
          {STYLES.map((s) => (
            <MenuItem
              key={s.id}
              active={!preview && s.id === node.styleId}
              icon={<Art source={{ kind: 'remote', url: stylePreview(s.id) }} alt="" className="h-7 w-9 shrink-0 rounded object-cover" />}
              onClick={() => {
                pickLook(node.id, { styleId: s.id })
                close()
              }}
            >
              {s.name}
            </MenuItem>
          ))}
        </>
      )}
    </Popover>
  )
}

/** 显卡用不了时，用它的卡片在「开始生成」的位置说明原因，一键换成外部模型 */
export function GpuLocked({ node, down }: { node: GenNode; down: string }) {
  const [first] = enabledModels(useStudio((s) => s.spaces[s.userId].channels), 'image')
  return (
    <div role="status" data-testid="gpu-locked" className="rounded-lg border border-line bg-sunken p-2.5 text-xs text-ink-2">
      <p className="flex items-start gap-1.5">
        <Lock size={13} className="mt-px shrink-0" />
        <span className="min-w-0">{node.tool ? `${TOOLS[node.tool].name}只能用共享显卡，现在用不了：` : '共享显卡现在用不了：'}{down}。</span>
      </p>
      {!node.tool && (
        <button onClick={() => (first ? pickOutside(node, first.key) : openSettings('image'))} className="btn-primary mt-2 w-full">
          <Globe size={14} className="shrink-0" />
          <span className="truncate">{first ? `改用 ${first.label}` : '去设置里勾选生图模型'}</span>
        </button>
      )}
    </div>
  )
}

export function ModelPicker({ node }: { node: GenNode }) {
  const channels = useStudio((s) => s.spaces[s.userId].channels)
  const images = enabledModels(channels, 'image')
  const shared = node.source === 'shared' ? sharedModelOf(node.styleId) : null
  const current = imageModelOf(channels, node)
  const name = shared?.name ?? current?.label ?? '重新选择模型'
  const down = useStudio((s) => downText(s.gpu))
  const Icon = shared ? (down ? Lock : Cpu) : Globe
  const styleOnly = !!templateOf(node.templateId)?.needsRef
  const able = SHARED_MODELS.filter((m) => m === shared || fits(m, node, styleOnly))
  const rest = SHARED_MODELS.filter((m) => !able.includes(m)).map((m) => m.name)
  return (
    <Popover
      label="选择生图模型"
      align="right"
      className="max-h-[340px] w-64 overflow-y-auto"
      trigger={({ open, toggle }) => (
        <button onClick={toggle} aria-expanded={open} aria-label={`生图模型：${name}`} title={name} className="flex h-7 max-w-[180px] items-center gap-1 rounded-md px-1.5 text-xs text-ink-2 hover:bg-hover hover:text-ink">
          <Icon size={13} className="shrink-0" />
          <span className="truncate">{name}</span>
          <ChevronDown size={12} className="shrink-0 text-ink-3" />
        </button>
      )}
    >
      {(close) => (
        // 显卡用不了时，能用的排前面
        <div className={cx('flex', down ? 'flex-col-reverse' : 'flex-col')}>
          <div role="group" aria-label="共享显卡">
            <MenuHeading>{down ? '共享显卡（现在用不了）' : '共享显卡'}</MenuHeading>
            {down && <p className="px-2.5 pb-1.5 text-xs text-ink-2">{down}</p>}
            {able.map((m) => (
              <MenuOption
                key={m.name}
                selected={m === shared}
                disabled={!!down}
                after={down && <Lock size={12} className="shrink-0" />}
                onClick={() => {
                  pickSharedModel(node.id, m)
                  close()
                }}
              >
                {m.name}
              </MenuOption>
            ))}
            {rest.length > 0 && <p className="px-2.5 py-1.5 text-xs text-ink-3">这张卡{styleOnly ? '是 Krea 专用模板' : `要按「${MODE_NAME[node.mode!]}」画`}，{rest.join('、')} 画不了，没有列出</p>}
          </div>
          <div>
            <ModelList
              models={images}
              current={current?.key}
              onPick={(key) => {
                pickOutside(node, key)
                close()
              }}
            />
            {images.length === 0 && (
              <button onClick={() => (close(), openSettings('image'))} className="block w-full rounded-lg px-2.5 py-2 text-left hover:bg-hover">去设置里勾选生图模型</button>
            )}
          </div>
        </div>
      )}
    </Popover>
  )
}

/** 「AI 润色」旁边的小箭头：选润色用哪个对话模型，所有卡片共用 */
export function PolishModel({ disabled }: { disabled: boolean }) {
  const { channels, polishModelKey, chatModelKey } = useStudio((s) => s.spaces[s.userId])
  const models = enabledModels(channels, 'chat')
  const now = polishModelOf(channels, polishModelKey, chatModelKey)
  const own = polishModelKey && now?.members.some((m) => m.key === polishModelKey) ? now : undefined
  const chat = currentChatModel(channels, chatModelKey)
  const pick = (key: string, close: () => void) => {
    saveChatPrefs({ polishModelKey: key })
    close()
  }
  return (
    <Popover
      label="选择润色模型"
      align="right"
      className="max-h-[300px] w-64 overflow-y-auto"
      trigger={({ open, toggle }) => (
        <button disabled={disabled} onClick={toggle} aria-expanded={open} aria-label={`润色模型：${own?.label ?? '跟随 AI 助手'}`} title={`润色用 ${now?.label ?? '还没有可用的模型'}，点开可换`} className="-mr-1 flex h-7 w-6 items-center justify-center rounded-md text-accent hover:bg-accent-soft disabled:opacity-50">
          <ChevronDown size={13} />
        </button>
      )}
    >
      {(close) => (
        <MenuList>
          <MenuHeading>AI 润色用哪个模型</MenuHeading>
          {models.length ? (
            <>
              <MenuOption selected={!own} onClick={() => pick('', close)}>跟随 AI 助手{chat && `（${chat.label}）`}</MenuOption>
              <ModelList models={models} current={own?.key} onPick={(key) => pick(key, close)} />
            </>
          ) : (
            <MenuOption onClick={() => (close(), openSettings('chat'))}>去设置里勾选对话模型</MenuOption>
          )}
        </MenuList>
      )}
    </Popover>
  )
}

function ParamField({ param, chosen, onChange }: { param: ModelParam; chosen?: ParamValue; onChange: (v: ParamValue | undefined) => void }) {
  const value = valueOf(param, chosen)
  if (param.type === 'number')
    return (
      <input
        type="number"
        min={param.min}
        max={param.max}
        step={param.step ?? 'any'}
        value={typeof chosen === 'number' ? chosen : ''}
        placeholder={param.default === undefined ? '默认' : String(param.default)}
        onChange={(e) => onChange(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : undefined)}
        // 写完再收进允许的范围，边写边改会打断输入
        onBlur={() => typeof chosen === 'number' && value !== chosen && onChange(value)}
        className="field"
      />
    )
  const options = param.type === 'select' ? param.options : [{ value: true, label: '开' }, { value: false, label: '关' }]
  return (
    <select value={options.findIndex((o) => o.value === value)} onChange={(e) => onChange(options[+e.target.value]?.value)} className="field">
      {param.default === undefined && <option value={-1}>默认</option>}
      {options.map((o, i) => <option key={i} value={i}>{o.label}</option>)}
    </select>
  )
}

/** 当前模型的可调参数，服务器给几项就显示几项 */
export function ModelParams({ node }: { node: GenNode }) {
  const channels = useStudio((s) => s.spaces[s.userId].channels)
  const params = imageModelOf(channels, node)?.model.params
  if (!params?.length) return null
  return (
    <div role="group" aria-label="模型参数" className="grid grid-cols-2 gap-2">
      {params.map((p) => (
        <label key={p.key} className="min-w-0 text-xs text-ink-2">
          <span className="mb-1 block truncate" title={p.label}>{p.label}</span>
          <ParamField
            param={p}
            chosen={node.params?.[p.key]}
            onChange={(v) => {
              const { [p.key]: _, ...rest } = node.params ?? {}
              patchNode(node.id, { params: v === undefined ? rest : { ...rest, [p.key]: v } })
            }}
          />
        </label>
      ))}
    </div>
  )
}

/** 改图、图生图的常用句子。已经 @ 的参考图留着，没 @ 就带上连着的第一张 */
export function PresetPicker({ node }: { node: GenNode }) {
  const fill = (name: string, prompt: string) => {
    const doc = activeCanvas(useStudio.getState())
    const used = usedRefs(doc, node)
    const refs = used.length ? used : linkedRefs(doc, node.id).slice(0, 1)
    writePrompt(node.id, `${refs.map((r) => `@${labelOf(r.name)} `).join('')}${prompt}`, `已换成「${name}」的描述`)
  }
  return (
    <div role="group" aria-label={node.mode === 'edit' ? '改图预设' : '画风预设'} className="flex flex-wrap gap-1.5">
      {(node.mode === 'edit' ? EDIT_PRESETS : RESTYLE_PRESETS).map((p) => (
        <button key={p.id} title={p.hint} onClick={() => fill(p.name, p.prompt)} className="rounded-full border border-line px-2.5 py-1 text-xs text-ink-2 hover:border-line-strong hover:text-ink">{p.name}</button>
      ))}
    </div>
  )
}

/** 七种比例放不进一行分段按钮，形状在上、数字在下 */
export function RatioPicker<T extends Ratio | 'same'>({ label, value, onChange, same }: { label: string; value: T; onChange: (v: T) => void; same?: boolean }) {
  const cell = (v: T, shape: ReactNode, text: string, title?: string) => (
    <button key={v} title={title} aria-pressed={v === value} onClick={() => onChange(v)} className={cx('flex h-10 min-w-0 flex-1 flex-col items-center justify-end gap-1 rounded-md pb-1 text-[11px] leading-none tabular-nums transition-colors', v === value ? 'bg-raised font-semibold text-ink shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.05)]' : 'text-ink-2 hover:text-ink')}>
      <span className="flex flex-1 items-center pt-1">{shape}</span>
      {text}
    </button>
  )
  return (
    <div role="group" aria-label={label} className="flex rounded-lg bg-sunken p-0.5">
      {same && cell('same' as T, <ImageIcon size={13} />, '原图', '跟原图一样')}
      {RATIOS.map((r) => cell(r.value as T, <span className="rounded-[2px] border-[1.5px] border-current" style={{ width: r.w, height: r.h }} />, r.value))}
    </div>
  )
}
