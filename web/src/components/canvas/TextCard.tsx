import { Type } from 'lucide-react'
import { memo } from 'react'
import { patchNode } from '../../store/canvas'
import type { TextNode } from '../../types'
import { NodeShell } from './NodeShell'

export const TextCard = memo(function TextCard({ node }: { node: TextNode }) {
  return (
    <NodeShell node={node} label={`文本卡：${node.title}`} input={false}>
      <div className="flex h-12 items-center gap-2 pl-4 pr-6">
        <Type size={15} className="shrink-0 text-ink-3" />
        <input value={node.title} onChange={(e) => patchNode(node.id, { title: e.target.value })} maxLength={20} aria-label="卡片标题" className="min-w-0 flex-1 rounded bg-transparent text-[14px] font-semibold outline-none focus-visible:bg-sunken" />
      </div>
      <div className="px-3 pb-3">
        <textarea
          value={node.text}
          onChange={(e) => patchNode(node.id, { text: e.target.value })}
          data-scroll
          rows={5}
          placeholder="写下画面、故事或分镜，一句大白话就行"
          aria-label="文本内容"
          className="field resize-y !px-3 !py-2.5 leading-relaxed"
        />
        <p className="mt-1.5 px-1 text-right text-xs tabular-nums text-ink-3">{node.text.length} 字</p>
      </div>
    </NodeShell>
  )
})
