import { Command } from 'cmdk'
import { useAtom } from 'jotai'
import { useEffect, useState } from 'react'
import { type CommandDef, commands, formatShortcut } from '../commands/registry'
import { paletteOpenAtom } from './atoms'

export function CommandPalette() {
  const [open, setOpen] = useAtom(paletteOpenAtom)
  const [list, setList] = useState<CommandDef[]>(() => commands.list())
  useEffect(() => commands.subscribe(() => setList(commands.list())), [])
  useEffect(() => {
    if (open) setList(commands.list())
  }, [open])

  const groups = new Map<string, CommandDef[]>()
  for (const c of list) groups.set(c.group, [...(groups.get(c.group) ?? []), c])

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Command palette"
      className="fs-palette"
      overlayClassName="fs-palette-overlay"
      contentClassName="fs-palette-content"
    >
      <Command.Input placeholder="Type a command, sample, population or parameter…" autoFocus />
      <Command.List>
        <Command.Empty>No matching commands.</Command.Empty>
        {[...groups.entries()].map(([group, cmds]) => (
          <Command.Group key={group} heading={group}>
            {cmds.map((c) => (
              <Command.Item
                key={c.id}
                value={`${c.title} ${c.id}`}
                onSelect={() => {
                  setOpen(false)
                  void commands.run(c.id)
                }}
              >
                <span>{c.title}</span>
                {c.shortcut && <kbd className="fs-kbd">{formatShortcut(c.shortcut)}</kbd>}
              </Command.Item>
            ))}
          </Command.Group>
        ))}
      </Command.List>
    </Command.Dialog>
  )
}
