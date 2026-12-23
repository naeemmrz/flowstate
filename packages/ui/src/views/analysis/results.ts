import type { AnalysisResult } from '@flowstate/engine'
import type { ParamInfo } from '@flowstate/schemas'
import type { GateDoc } from '@flowstate/state'
import { plainCell } from '../../export/svgText'
import { paramLabel } from '../gating/lib'

/** `BUV395-A · CD3` for every parameter of the given samples (first sample wins). */
export function paramLabelMap(
  samples: { params: Pick<ParamInfo, 'name' | 'stain'>[] }[],
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of samples) for (const p of s.params) out[p.name] ??= paramLabel(p)
  return out
}

/** Events the run represents vs. fitted, and whether non-fitted events lack values. */
export function runCoverage(result: AnalysisResult): {
  used: number
  total: number
  subsampled: boolean
  propagated: boolean
} {
  const total = Math.max(result.n_total ?? result.n_used, result.n_used)
  const subsampled = result.n_used < total
  return { used: result.n_used, total, subsampled, propagated: Boolean(result.propagated) }
}

const BIG = 1e30
export const EMBEDDED_SUFFIX = 'embedded subsample'

/** Range gate keeping events that have an embedding value (NaN outside the fitted subsample). */
export function isEmbeddedGate(
  g: GateDoc,
  column: string,
  parent: string | null,
  stepId?: string,
): boolean {
  return (
    g.parent === parent &&
    (g.stepId === undefined || stepId === undefined || g.stepId === stepId) &&
    g.dims.length === 1 &&
    g.dims[0]?.param === column &&
    g.shape.kind === 'range' &&
    (g.shape.x[0] ?? 0) <= -BIG &&
    (g.shape.x[1] ?? 0) >= BIG
  )
}

export function embeddedGate(
  id: string,
  runName: string,
  column: string,
  parent: string | null,
  stepId?: string,
) {
  return {
    id,
    name: `${runName} · ${EMBEDDED_SUFFIX}`,
    parent,
    ...(stepId ? { stepId } : {}),
    dims: [{ param: column, transform: { type: 'linear' as const } }],
    shape: { kind: 'range' as const, x: [-BIG, BIG] as [number, number] },
  } satisfies GateDoc
}

/** Population the run's inputs share (null = all events); undefined when they differ. */
export function sharedInputPopulation(request: unknown): string | null | undefined {
  const inputs = (request as { inputs?: { population: string | null }[] }).inputs ?? []
  if (inputs.length === 0) return null
  const first = inputs[0]?.population ?? null
  return inputs.every((i) => (i.population ?? null) === first) ? first : undefined
}

const csvCell = (v: string | number): string => {
  const s = plainCell(String(v))
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** Long-format abundance table: one row per sample x cluster with count and % of the sample. */
export function abundanceCsv(
  samples: string[],
  counts: number[][],
  clusterLabel: (id: number) => string,
): string {
  const rows: (string | number)[][] = [['sample', 'cluster', 'count', 'percent']]
  samples.forEach((name, si) => {
    const row = counts[si] ?? []
    const total = row.reduce((a, b) => a + b, 0)
    row.forEach((c, ci) => {
      rows.push([name, clusterLabel(ci + 1), c, total > 0 ? ((100 * c) / total).toFixed(3) : '0'])
    })
  })
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\n')}\n`
}

/** Positions (0..1 along the bar) of ticks inside a colour range. */
export function legendTicks<T extends { value: number }>(
  ticks: T[],
  range: [number, number],
  minGap = 0,
): (T & { pos: number })[] {
  const [lo, hi] = range
  const span = hi - lo || 1
  const all = ticks
    .filter((t) => t.value >= lo - span * 1e-9 && t.value <= hi + span * 1e-9)
    .map((t) => ({ ...t, pos: (t.value - lo) / span }))
    .sort((a, b) => a.pos - b.pos)
  // labels closer than `minGap` (a fraction of the bar) would print over each other ("0 1" on
  // an arcsinh bar): keep the first of them
  const out: (T & { pos: number })[] = []
  for (const t of all) {
    const last = out[out.length - 1]
    if (!last || t.pos - last.pos >= minGap) out.push(t)
  }
  return out
}
