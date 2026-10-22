/** Readable summaries of importer messages: one line per kind or sample, the raw text kept for Details. */
export interface WarningItem {
  /** Short, plain-language line. */
  summary: string
  /** Original messages behind it, verbatim. */
  raw: string[]
  /** Sample (file) the messages are about, when known. */
  sample?: string
}

const SHORT = 110

/** First clause of a message, cut at a word boundary when it is long. */
export function shorten(msg: string, max = SHORT): string {
  const one = msg.replace(/\s+/g, ' ').trim()
  const cut = one.search(/\. [A-Z]/)
  const first = cut > 20 ? one.slice(0, cut) : one
  if (first.length <= max) return first
  const at = first.lastIndexOf(' ', max - 1)
  return `${first.slice(0, at > max / 2 ? at : max - 1)}…`
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`

/**
 * FlowJo / Gating-ML importer messages, merged where they differ only in the gate or population
 * ("gate 'X' skipped: why" for many gates becomes "3 gates skipped: why").
 */
export function summariseImporter(messages: string[]): WarningItem[] {
  const groups = new Map<string, { kind: string; why: string; raw: string[] }>()
  const order: string[] = []
  const add = (key: string, kind: string, why: string, raw: string) => {
    const g = groups.get(key)
    if (g) g.raw.push(raw)
    else {
      groups.set(key, { kind, why, raw: [raw] })
      order.push(key)
    }
  }
  for (const m of messages) {
    const gate =
      /^(gate|quadrant|population|ellipsoid|polygon|rectangle) '.*?' skipped: (.+)$/s.exec(m)
    const bool =
      /^boolean population '.*?' (skipped: it refers to unknown population|has no dependents; skipped)/.exec(
        m,
      )
    if (gate) add(`${gate[1]}:${gate[2]}`, gate[1] ?? 'gate', shorten(gate[2] ?? ''), m)
    else if (bool)
      add(
        `bool:${bool[1]}`,
        'boolean',
        bool[1]?.startsWith('has') ? 'it has no dependents' : 'it refers to an unknown population',
        m,
      )
    else add(`msg:${m}`, 'other', shorten(m), m)
  }
  return order.map((key) => {
    const g = groups.get(key) as { kind: string; why: string; raw: string[] }
    const n = g.raw.length
    const summary =
      g.kind !== 'boolean' && g.kind !== 'other'
        ? `${plural(n, g.kind)} skipped: ${g.why}`
        : g.kind === 'boolean'
          ? `${plural(n, 'boolean population')} skipped: ${g.why}`
          : g.why
    return { summary, raw: g.raw }
  })
}

/** FCS reader and import notes, one line per sample with the count of notes behind it. */
export function summarisePerSample(items: { name: string; message: string }[]): WarningItem[] {
  const by = new Map<string, string[]>()
  for (const w of items) by.set(w.name, [...(by.get(w.name) ?? []), w.message])
  return [...by].map(([name, msgs]) => {
    const first = shorten(msgs[0] ?? '')
    const more = msgs.length - 1
    return {
      sample: name,
      summary: `${name}: ${first}${more > 0 ? ` (and ${plural(more, 'more note')})` : ''}`,
      raw: msgs,
    }
  })
}

/** Raw text of an item for Details (and copying). */
export const rawText = (it: WarningItem): string => it.raw.join('\n')
