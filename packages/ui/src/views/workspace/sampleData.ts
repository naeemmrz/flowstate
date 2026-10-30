import type { DroppedGroup } from './dnd'

/** What `samples/tutorials.json` lists: the tutorial data shipped with the app, one group per data set. */
export interface TutorialManifest {
  groups: {
    name: string
    dir: string
    files: { name: string; tags?: Record<string, string> }[]
  }[]
}

export interface SampleSet {
  groups: DroppedGroup[]
  /** Files that go into the current group. */
  loose: File[]
  /** Tags to set once imported, by file name. */
  tags: Record<string, Record<string, string>>
  /** The tag columns to show afterwards. */
  tagColumns: string[]
}

type Fetch = (url: string) => Promise<Response>

/**
 * The files behind "Try with sample data": the tutorial data sets (`conventional_facs` and `cytof`)
 * when the app ships them, otherwise the three small test files. The browser storage key
 * `flowstate.samples = basic` forces the small set (the test suite uses it to stay quick).
 */
export async function loadSampleSet(
  base: string,
  get: Fetch = (u) => fetch(u),
  basic = false,
): Promise<SampleSet> {
  const read = async (path: string, name: string) =>
    new File([await (await get(`${base}samples/${path}`)).arrayBuffer()], name)
  if (!basic) {
    try {
      const res = await get(`${base}samples/tutorials.json`)
      const ct = res.headers.get('content-type') ?? ''
      if (res.ok && !ct.includes('html')) {
        const m = (await res.json()) as TutorialManifest
        if (m.groups.length > 0) {
          const groups: DroppedGroup[] = []
          const tags: SampleSet['tags'] = {}
          const cols: string[] = []
          for (const g of m.groups) {
            const files = await Promise.all(g.files.map((f) => read(`${g.dir}/${f.name}`, f.name)))
            groups.push({ name: g.name, files })
            for (const f of g.files)
              if (f.tags) {
                tags[f.name] = f.tags
                for (const k of Object.keys(f.tags)) if (!cols.includes(k)) cols.push(k)
              }
          }
          return { groups, loose: [], tags, tagColumns: cols }
        }
      }
    } catch {
      // not shipped (a development build): use the small test files
    }
  }
  const names = ['demo_pbmc.fcs', 'fortessa_fcs30.fcs', 'test_comp_example.fcs']
  const files = await Promise.all(names.map((n) => read(n, n)))
  return { groups: [], loose: files, tags: {}, tagColumns: [] }
}
