import { BookText } from 'lucide-react'
import { cx } from '../../lib/format'
import { groupTemplates, type PromptTemplate } from '../../content/templates'
import { useStudio } from '../../store/studio'
import { openSettings } from '../../store/ui'
import { MenuHeading, MenuList, MenuOption } from './Picker'
import { Popover } from './Popover'

/** 对话框里的「模板」按钮：只列出已勾选的模板。菜单以对话框为基准展开，和它同宽、不挡住文字 */
export function TemplateMenu({ onPick }: { onPick: (t: PromptTemplate) => void }) {
  const ids = useStudio((s) => s.spaces[s.userId].templateIds)
  return (
    <Popover
      up
      label="选择模板"
      rootClassName="!static shrink-0"
      className="right-0 max-h-[min(340px,45dvh)] overflow-y-auto"
      trigger={({ open, toggle }) => (
        <button onClick={toggle} aria-haspopup="dialog" aria-expanded={open} title="选一个已勾选的模板，填入对话框" className={cx('flex h-7 items-center gap-1 rounded-lg px-2 text-xs transition-colors hover:bg-hover hover:text-ink', open ? 'bg-hover text-ink' : 'text-ink-2')}>
          <BookText size={13} />
          模板
        </button>
      )}
    >
      {(close) => (
        <MenuList>
          {ids.length === 0 && (
            <>
              <p className="px-2.5 pb-1.5 pt-2 text-ink-2">还没有勾选模板。去设置里勾上想用的，就会出现在这里。</p>
              <MenuOption onClick={() => (close(), openSettings('templates'))}>去勾选模板</MenuOption>
            </>
          )}
          {groupTemplates(ids).map(({ group, items }) => (
            <div key={group} role="group" aria-label={group}>
              <MenuHeading>{group}</MenuHeading>
              {items.map((t) => (
                <MenuOption
                  key={t.id}
                  onClick={() => {
                    close()
                    onPick(t)
                  }}
                >
                  {t.name}
                </MenuOption>
              ))}
            </div>
          ))}
        </MenuList>
      )}
    </Popover>
  )
}
