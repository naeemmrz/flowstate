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

type NotesDoc = Pick<WorkspaceDoc, 'samples' | 'sampleOrder' | 'transformDefaults' | 'groups'>

/**
 * Whether a gate of the sample's group is drawn on `param` with geometry the sample shares (a gate
 * tailored for this sample is in its own units).
 */
function gatedOn(doc: Pick<WorkspaceDoc, 'groups'>, sample: SampleDoc, param: string): boolean {
  const g = doc.groups[sample.groupId]
  if (!g) return false
  const own = g.tailored[sample.id] ?? {}
  return Object.values(g.gates).some((x) => !own[x.id] && x.dims.some((d) => d.param === param))
}

/**
 * The samples a gate on `param` may have been drawn on: the others of the same group that read it
 * by name (else those of any group).
 */
function drawnOn(doc: NotesDoc, sample: SampleDoc, param: string): SampleDoc[] {
  const all = doc.sampleOrder
    .map((id) => doc.samples[id])
    .filter(
      (s): s is SampleDoc => !!s && s.id !== sample.id && s.params.some((p) => p.name === param),
    )
  const same = all.filter((s) => s.groupId === sample.groupId)
  return same.length ? same : all
}

const spread = (a: number, b: number): number => {
  const lo = Math.min(a, b)
  return lo > 0 ? Math.max(a, b) / lo : 1
}

/**
 * Warnings for gate parameter `param` read from `channel` of `sample`: a range or scale that
 * differs a lot from every sample the gate could have been drawn on (its edges are in another
 * file's units), and a mapping that joins different markers. Range and scale are only reported
 * when a shared gate of the group uses `param`, and range never for mass channels (their $PnR is
 * the file's maximum, not a scale). Empty when nothing is suspect.
 */
export function mapNotes(
  doc: NotesDoc,
  sample: SampleDoc,
  param: string,
  channel: string,
): MapNote[] {
  const ch = sample.params.find((p) => p.name === channel)
  if (!ch) return []
  const out: MapNote[] = []
  const tip = 'Gate edges are in the other file’s units: consider Edit for this sample only.'
  const refs = gatedOn(doc, sample, param) ? drawnOn(doc, sample, param) : []
  const info = (s: SampleDoc) => s.params.find((p) => p.name === param) as ParamInfo
  // The closest file is the most charitable guess of where the gate was drawn.
  const ref = refs.reduce<SampleDoc | undefined>(
    (best, s) =>
      !best || spread(ch.range, info(s).range) < spread(ch.range, info(best).range) ? s : best,
    undefined,
  )
  if (ref) {
    const rp = info(ref)
    const mass = ch.kind === 'mass' || rp.kind === 'mass'
    if (!mass && spread(ch.range, rp.range) >= RANGE_RATIO_WARN)
      out.push({
        kind: 'range',
        param,
        channel,
        text: `Ranges differ: ${channel} spans ${fmtRange(ch.range)} here, '${param}' spans ${fmtRange(rp.range)} in ${ref.name}. ${tip}`,
      })
    const here =
      sample.transforms[channel] ?? doc.transformDefaults[channel] ?? defaultTransform(ch)
    const types = refs.map(
      (s) =>
        (s.transforms[param] ?? doc.transformDefaults[param] ?? defaultTransform(info(s))).type,
    )
    if (!types.includes(here.type))
      out.push({
        kind: 'scale',
        param,
        channel,
        text: `Scales differ: ${channel} is ${here.type} here, '${param}' is ${types[refs.indexOf(ref)]} in ${ref.name}. ${tip}`,
      })
  }
  if (channel !== param) {
    const rp = referenceSample(doc, sample, param)?.params.find((p) => p.name === param)
    const a = rp ? markerKey(rp) : ''
    const b = markerKey(ch)
    if (rp && a && b && a !== b)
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
export function axisNotes(doc: NotesDoc, sample: SampleDoc, params: readonly string[]): MapNote[] {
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
