import { describe, expect, it } from 'vitest'
import { commands, matchesShortcut } from './registry'

describe('command registry', () => {
  it('registers, lists, runs, unregisters', async () => {
    let ran = 0
    const off = commands.register({
      id: 'test.ping',
      title: 'Ping',
      group: 'Debug',
      run: () => void ran++,
    })
    expect(commands.list().some((c) => c.id === 'test.ping')).toBe(true)
    expect(await commands.run('test.ping')).toBe(true)
    expect(ran).toBe(1)
    off()
    expect(await commands.run('test.ping')).toBe(false)
  })
  it('matches chords', () => {
    const ev = {
      key: 'k',
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    } as KeyboardEvent
    expect(matchesShortcut(ev, 'mod+k')).toBe(true)
    expect(matchesShortcut(ev, 'shift+k')).toBe(false)
  })
})
