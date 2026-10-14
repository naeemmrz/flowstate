import { describe, expect, it } from 'vitest'
import {
  addRecent,
  MAX_RECENT,
  type RecentEntry,
  recentKey,
  removeRecent,
  reopenable,
} from './recent'

const p = (path: string) => ({ name: path.split(/[\\/]/).pop() ?? path, path })

describe('recent projects', () => {
  it('adds to the front and moves a reopened file up instead of duplicating it', () => {
    let list: RecentEntry[] = []
    list = addRecent(list, p('/d/a.flowstate'), 1)
    list = addRecent(list, p('/d/b.flowstate'), 2)
    list = addRecent(list, p('/d/a.flowstate'), 3)
    expect(list.map((e) => e.name)).toEqual(['a.flowstate', 'b.flowstate'])
    expect(list[0]?.at).toBe(3)
  })

  it('keeps at most MAX_RECENT entries', () => {
    let list: RecentEntry[] = []
    for (let i = 0; i < MAX_RECENT + 3; i++) list = addRecent(list, p(`/d/${i}.flowstate`), i)
    expect(list).toHaveLength(MAX_RECENT)
    expect(list[0]?.name).toBe(`${MAX_RECENT + 2}.flowstate`)
  })

  it('treats Windows paths case-insensitively', () => {
    let list = addRecent([], p('C:\\Data\\Run.flowstate'), 1)
    list = addRecent(list, p('c:\\data\\run.flowstate'), 2)
    expect(list).toHaveLength(1)
    expect(recentKey(p('/Data/Run.flowstate'))).not.toBe(recentKey(p('/data/run.flowstate')))
  })

  it('removes an entry', () => {
    const list = addRecent(addRecent([], p('/a.flowstate'), 1), p('/b.flowstate'), 2)
    expect(removeRecent(list, p('/a.flowstate')).map((e) => e.name)).toEqual(['b.flowstate'])
  })

  it('stores only what it needs and lists only reopenable files', () => {
    const [e] = addRecent([], { name: 'x.flowstate', path: '/x.flowstate' }, 5)
    expect(e).toEqual({ name: 'x.flowstate', path: '/x.flowstate', at: 5 })
    expect(reopenable({ name: 'downloaded.flowstate' })).toBe(false)
    expect(reopenable({ name: 'x.flowstate', path: '/x.flowstate' })).toBe(true)
  })
})
