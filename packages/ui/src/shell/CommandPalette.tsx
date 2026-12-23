import { Command } from 'cmdk'
import { useAtom } from 'jotai'
import { useEffect, useState } from 'react'
import { type CommandDef, commands, paletteScore } from '../commands/registry'
import { paletteOpenAtom } from './atoms'
import { keyLabel } from './ShortcutsDialog'

const filter = (_value: string, search: string, keywords?: string[]) =>
  paletteScore(keywords?.[0] ?? '', search)

export function CommandPalette() {
  const [open, setOpen] = useAtom(paletteOpenAtom)
  const [list, setList] = useState<CommandDef[]>(() => commands.list())
  useEffect(() => commands.subscribe(() => setList(commands.list())), [])
  useEffect(() => {
    if (open) setList(commands.list())
  }, [open])

  const groups = new Map<string, CommandDef[]>()
  for (const c of list) {
    if (c.hidden) continue
    groups.set(c.group, [...(groups.get(c.group) ?? []), c])
  }

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Command palette"
      className="fs-palette"
      overlayClassName="fs-palette-overlay"
      contentClassName="fs-palette-content"
      filter={filter}
    >
      <Command.Input placeholder="Type a command…" autoFocus />
      <Command.List>
        <Command.Empty>No matching commands.</Command.Empty>
        {[...groups.entries()].map(([group, cmds]) => (
          <Command.Group key={group} heading={group}>
            {cmds.map((c) => {
              const key = c.shortcut ?? c.viewKey
              const disabled = c.enabled ? !c.enabled() : false
              return (
                <Command.Item
                  key={c.id}
                  value={c.id}
                  keywords={[c.keywords ? `${c.title} ${c.keywords}` : c.title]}
                  disabled={disabled}
                  onSelect={() => {
                    setOpen(false)
                    void commands.run(c.id)
                  }}
                >
                  <span>{c.title}</span>
                  <span className="fs-palette-meta">
                    {disabled && <span className="fsx-muted">Not available</span>}
                    {key && <kbd className="fs-kbd">{keyLabel(key)}</kbd>}
                  </span>
                </Command.Item>
              )
            })}
          </Command.Group>
        ))}
      </Command.List>
    </Command.Dialog>
  )
}
