import type { ParamInfo } from '@flowstate/schemas'
import type { SampleDoc, WorkspaceDoc } from './document'
import { defaultTransform, mappedParam, markerKey } from './selectors'

/** Ranges ($PnR) this many times apart (either way) are reported: gate edges would not fit. */
export const RANGE_RATIO_WARN = 4

export interface MapNote {
  kind: 'range' | 'scale' | 'marker'
  /** The gate (group) parameter. */
  param: string
  /** The sample's channel standing in for it (the parameter itself when not mapped). */
  channel: string
  text: string
}

const fmtRange = (n: number): string => Math.round(n).toLocaleString('en-US')
const markerText = (p: ParamInfo): string => p.stain?.trim() || p.name.split(/\s+/)[0] || p.name

/**
 * The sample, other than `sample`, whose own channel `param` the group's gates were drawn on: the
 * first sample of the same group (else of any group) that has it by name.
 */
export function referenceSample(
  doc: Pick<WorkspaceDoc, 'samples' | 'sampleOrder'>,
  sample: SampleDoc,
  param: string,
): SampleDoc | undefined {
  const has = (s: SampleDoc | undefined): s is SampleDoc =>
    !!s && s.id !== sample.id && s.params.some((p) => p.name === param)
  const all = doc.sampleOrder.map((id) => doc.samples[id])
  return all.find((s) => has(s) && s.groupId === sample.groupId) ?? all.find(has)
}

/**
 * Warnings for gate parameter `param` read from `channel` of `sample`: a range or scale that
 * differs a lot from the one the gate was drawn on (its edges are in the other file's units), and
 * a mapping that joins different markers. Empty when nothing is suspect.
 */
export function mapNotes(
  doc: Pick<WorkspaceDoc, 'samples' | 'sampleOrder' | 'transformDefaults'>,
  sample: SampleDoc,
  param: string,
  channel: string,
): MapNote[] {
  const ch = sample.params.find((p) => p.name === channel)
  const ref = referenceSample(doc, sample, param)
  const rp = ref?.params.find((p) => p.name === param)
  if (!ch || !ref || !rp) return []
  const out: MapNote[] = []
  const mapped = channel !== param
  const here = sample.transforms[channel] ?? doc.transformDefaults[channel] ?? defaultTransform(ch)
  const there = ref.transforms[param] ?? doc.transformDefaults[param] ?? defaultTransform(rp)
  const lo = Math.min(ch.range, rp.range)
  const ratio = lo > 0 ? Math.max(ch.range, rp.range) / lo : 1
  const tip = 'Gate edges are in the other file’s units: consider Edit for this sample only.'
  if (ratio >= RANGE_RATIO_WARN)
    out.push({
      kind: 'range',
      param,
      channel,
      text: `Ranges differ: ${channel} spans ${fmtRange(ch.range)} here, '${param}' spans ${fmtRange(rp.range)} in ${ref.name}. ${tip}`,
    })
  if (here.type !== there.type)
    out.push({
      kind: 'scale',
      param,
      channel,
      text: `Scales differ: ${channel} is ${here.type} here, '${param}' is ${there.type} in ${ref.name}. ${tip}`,
    })
  if (mapped) {
    const a = markerKey(rp)
    const b = markerKey(ch)
    if (a && b && a !== b)
      out.push({
        kind: 'marker',
        param,
        channel,
        text: `Different markers: '${param}' is ${markerText(rp)}, ${channel} is ${markerText(ch)}.`,
      })
  }
  return out
}

/**
 * `mapNotes` for each of the named parameters the sample can read, by gate parameter name or by
 * the mapped channel's name (a plot's axes are already on the channels).
 */
export function axisNotes(
  doc: Pick<WorkspaceDoc, 'samples' | 'sampleOrder' | 'transformDefaults'>,
  sample: SampleDoc,
  params: readonly string[],
): MapNote[] {
  const gate = (n: string) => sourceOfChannel(sample, n) ?? n
  return [...new Set(params.map(gate))].flatMap((p) => {
    const ch = mappedParam(sample, p)
    return ch ? mapNotes(doc, sample, p, ch) : []
  })
}

/**
 * The gate parameter of `sample` already mapped onto `channel`, other than `param` (two gate
 * parameters cannot share a channel: a gate drawn on it could not tell which one it is on).
 */
export function mapClash(sample: SampleDoc, param: string, channel: string): string | undefined {
  return Object.entries(sample.paramMap ?? {}).find(([k, v]) => v === channel && k !== param)?.[0]
}

/** Gate parameter that `channel` stands in for on this sample (the first, should two share it). */
export function sourceOfChannel(sample: SampleDoc, channel: string): string | undefined {
  return Object.entries(sample.paramMap ?? {}).find(([, v]) => v === channel)?.[0]
}
