/** 接口与模型的选取规则 */
import type { ApiChannel, ChannelModel, ChannelProtocol, GenNode, ModelKind } from '../types'
import { commonParams } from './params'

export const kindOf = (protocol: ChannelProtocol): ModelKind => (protocol === 'openai-images' ? 'image' : 'chat')

export const PUBLIC_GROUP = '公益模型'

interface Member {
  key: string
  channelId: string
  model: ChannelModel
}
/** 界面上的一个模型。几个公益接口里的同名模型合成一个，自己的接口不合并 */
export interface ModelOption {
  /** 提交时用的 `渠道ID::模型ID`。公益模型取第一个能用的，真正走哪个接口由服务器轮换 */
  key: string
  label: string
  model: ChannelModel
  enabled: boolean
  groupId: string
  /** 公益模型不显示渠道名，只有自己的接口才显示名称 */
  groupName: string
  members: Member[]
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** 某一类的全部模型，包括没勾选的。停用的接口不算 */
export function modelOptions(channels: ApiChannel[], kind: ModelKind): ModelOption[] {
  const groups: { channel: ApiChannel; members: Member[] }[] = []
  for (const channel of channels) {
    if (!channel.enabled || channel.raw) continue
    for (const model of channel.models) {
      if (model.kind !== kind) continue
      const member = { key: `${channel.id}::${model.id}`, channelId: channel.id, model }
      const twin = channel.scope === 'public' && groups.find((g) => g.channel.scope === 'public' && g.members.some((m) => same(m.model.id, model.id) || same(m.model.label, model.label)))
      if (twin) twin.members.push(member)
      else groups.push({ channel, members: [member] })
    }
  }
  return groups.map(({ channel, members }) => {
    const on = members.filter((m) => m.model.enabled)
    const usable = on.length ? on : members
    const isPublic = channel.scope === 'public'
    return {
      key: usable[0].key,
      label: members[0].model.label,
      model: { ...usable[0].model, params: commonParams(usable.map((m) => m.model.params)) },
      enabled: on.length > 0,
      groupId: isPublic ? 'public' : channel.id,
      groupName: isPublic ? PUBLIC_GROUP : channel.name.trim() || '我的接口',
      members,
    }
  })
}

export const enabledModels = (channels: ApiChannel[], kind: ModelKind) => modelOptions(channels, kind).filter((m) => m.enabled)

/** 以前选的可能是同名模型的另一个接口，也算选中 */
const findModel = (models: ModelOption[], key: string) => models.find((m) => m.members.some((x) => x.key === key))

/** 当前对话模型：选过的那个不可用时，退到第一个已勾选的 */
export function currentChatModel(channels: ApiChannel[], key: string) {
  const list = enabledModels(channels, 'chat')
  return findModel(list, key) ?? list[0] ?? null
}

/** AI 润色用的模型：单独选过、还能用就用它，否则和 AI 助手一样 */
export const polishModelOf = (channels: ApiChannel[], own: string, chat: string) => (own ? findModel(enabledModels(channels, 'chat'), own) : undefined) ?? currentChatModel(channels, chat)

/** 生图卡选的外部模型。用共享显卡，或选的模型已经不可用时为 null */
export const imageModelOf = (channels: ApiChannel[], node: Pick<GenNode, 'source' | 'imageModelKey'>) =>
  node.source === 'shared' ? null : (findModel(enabledModels(channels, 'image'), node.imageModelKey || node.source) ?? null)

/** 按来源归组，供模型菜单使用 */
export const groupModels = (models: ModelOption[]) => [...Map.groupBy(models, (m) => m.groupId)].map(([id, items]) => ({ id, name: items[0].groupName, items }))
