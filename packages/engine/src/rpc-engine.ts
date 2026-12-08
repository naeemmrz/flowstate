import type {
  AxisInfo,
  CompSpec,
  Gate,
  Hist1D,
  Hist2D,
  ParamInfo,
  PointsResult,
  StatsResult,
  Tick,
  TransformSpec,
} from '@flowstate/schemas'
import { SampleInfo } from '@flowstate/schemas'
import {
  ENGINE_CRASHED,
  ENGINE_CRASHED_RUN,
  isWasmTrap,
  OUT_OF_MEMORY,
  OUT_OF_MEMORY_RUN,
} from './trap'
import type {
  AnalysisRequest,
  AnalysisResult,
  AnalysisRunOptions,
  AutoCompRequest,
  AutoCompResult,
  BeadNormResult,
  ByteSource,
  DebarcodeRequest,
  DebarcodeResult,
  Engine,
  Hist1DRequest,
  Hist2DRequest,
  LoadOptions,
  PointsRequest,
  StatsRequest,
  Transport,
  WspImport,
} from './types'

/** First read of a streamed load (HEADER and, almost always, TEXT). */
const HEAD = 256 * 1024
/** Piece of the DATA segment sent per engine call. */
const CHUNK = 16 * 1024 * 1024

const f32 = (b: Uint8Array): Float32Array => {
  const copy = new Uint8Array(b.byteLength)
  copy.set(b)
  return new Float32Array(copy.buffer)
}

/** Typed engine over any `Transport`. Keeps the wire format in one place. */
export class RpcEngine implements Engine {
  constructor(private readonly t: Transport) {}
  get kind() {
    return this.t.kind
  }
  engineVersion() {
    return this.t.engineVersion()
  }
  onRestart(cb: () => void) {
    return this.t.onRestart?.(cb) ?? (() => undefined)
  }
  private async call<T>(method: string, req: unknown, bin?: Uint8Array) {
    const out = await this.t.rpc(method, JSON.stringify(req ?? {}), bin)
    return { value: (out.json ? JSON.parse(out.json) : {}) as T, bin: out.bin }
  }
  async hello(name: string) {
    return (await this.call<{ message: string }>('hello', { name })).value.message
  }
  async loadFcs(name: string, bytes: Uint8Array) {
    const { value } = await this.call<unknown>('load_fcs', { name }, bytes)
    return SampleInfo.parse(value)
  }
  async loadFcsFrom(name: string, src: ByteSource, opts: LoadOptions = {}) {
    // HEADER says where TEXT ends; the head handed over must hold all of it
    const first = await src.read(0, Math.min(src.size, HEAD))
    const textEnd = Number.parseInt(new TextDecoder().decode(first.subarray(18, 26)).trim(), 10)
    const head =
      textEnd >= first.byteLength && textEnd < src.size ? await src.read(0, textEnd + 1) : first
    const { value: b } = await this.call<{ token: string; data_begin: number; data_end: number }>(
      'load_fcs_begin',
      { size: src.size, every: opts.every && opts.every > 1 ? opts.every : null },
      head,
    )
    try {
      for (let at = b.data_begin; at < b.data_end; at += CHUNK) {
        const end = Math.min(b.data_end, at + CHUNK)
        await this.call('load_fcs_chunk', { token: b.token }, await src.read(at, end))
        opts.onProgress?.(end / src.size)
      }
      const { value } = await this.call<unknown>('load_fcs_end', { token: b.token, name })
      return SampleInfo.parse(value)
    } catch (e) {
      await this.call('load_fcs_abort', { token: b.token }).catch(() => undefined)
      throw e
    }
  }
  async unloadSample(sample: string) {
    await this.call('unload_sample', { sample })
  }
  async setCompensation(sample: string, comp: CompSpec | null) {
    await this.call('set_compensation', { sample, comp })
  }
  async evaluate(sample: string, gates: Gate[]) {
    return (
      await this.call<{ total: number; counts: Record<string, number> }>('evaluate', {
        sample,
        gates,
      })
    ).value
  }
  async hist2d(req: Hist2DRequest): Promise<Hist2D> {
    const { value, bin } = await this.call<Omit<Hist2D, 'data'>>('hist2d', req)
    return { ...value, data: f32(bin) }
  }
  async hist1d(req: Hist1DRequest): Promise<Hist1D> {
    const { value, bin } = await this.call<Omit<Hist1D, 'data'>>('hist1d', req)
    return { ...value, data: f32(bin) }
  }
  async points(req: PointsRequest): Promise<PointsResult> {
    const { value, bin } = await this.call<Omit<PointsResult, 'data'>>('points', req)
    return { ...value, data: f32(bin) }
  }
  async stats(req: StatsRequest) {
    return (await this.call<StatsResult>('stats', req)).value
  }
  async axisInfo(transform: TransformSpec, paramRange: number) {
    return (await this.call<AxisInfo>('axis_info', { transform, param_range: paramRange })).value
  }
  async axisTicks(transform: TransformSpec, range: [number, number]) {
    return (await this.call<{ ticks: Tick[] }>('axis_ticks', { transform, range })).value.ticks
  }
  async convert(transform: TransformSpec, values: number[], inverse: boolean) {
    return (await this.call<{ values: number[] }>('convert', { transform, values, inverse })).value
      .values
  }
  async autoComp(req: AutoCompRequest) {
    return (await this.call<AutoCompResult>('auto_comp', req)).value
  }
  async exportEvents(req: Parameters<Engine['exportEvents']>[0]) {
    return (await this.call('export_events', req)).bin
  }
  /**
   * With a fit-capable transport: prepare features here, fit them off this engine (progress, cancel),
   * then commit the outputs as derived columns. Otherwise a single in-process `run_analysis`.
   */
  async runAnalysis(req: AnalysisRequest, opts: AnalysisRunOptions = {}): Promise<AnalysisResult> {
    try {
      return await this.runAnalysisRaw(req, opts)
    } catch (e) {
      // a trap or a refused allocation reads as "unreachable": say what happened and what to do
      if (isWasmTrap(e) || (e instanceof Error && e.message === OUT_OF_MEMORY))
        throw new Error(OUT_OF_MEMORY_RUN)
      // the desktop engine panicked in a call of this run (prepare or commit)
      if (e instanceof Error && e.message === ENGINE_CRASHED) throw new Error(ENGINE_CRASHED_RUN)
      throw e
    }
  }
  private async runAnalysisRaw(
    req: AnalysisRequest,
    opts: AnalysisRunOptions,
  ): Promise<AnalysisResult> {
    const cancelled = () => new Error('Run cancelled.')
    if (opts.signal?.aborted) throw cancelled()
    if (!this.t.fit) return (await this.call<AnalysisResult>('run_analysis', req)).value
    const prep = await this.call<{ token: number; d: number; scaled: boolean; chunks: unknown[] }>(
      'analysis_prepare',
      req,
    )
    const { token, d, scaled, chunks } = prep.value
    let out: { json: string; bin: Uint8Array }
    try {
      if (opts.signal?.aborted) throw cancelled()
      const spec = { kind: req.kind, name: req.name, seed: req.seed, options: req.options }
      out = await this.t.fit(JSON.stringify({ ...spec, d, chunks }), prep.bin, opts)
    } catch (e) {
      await this.t.rpc('analysis_discard', JSON.stringify({ token })).catch(() => undefined)
      throw e
    }
    const { names, ...summary } = JSON.parse(out.json) as { names: string[] } & Omit<
      AnalysisResult,
      'columns' | 'new_params'
    >
    const commit = await this.call<Pick<AnalysisResult, 'columns' | 'new_params'>>(
      'analysis_commit',
      { token, names },
      out.bin,
    )
    return { ...summary, ...commit.value, scaled }
  }
  async getColumns(sample: string, names: string[]) {
    const { value, bin } = await this.call<{ n_events: number }>('get_columns', { sample, names })
    const all = f32(bin)
    const n = value.n_events
    return names.map((_, i) => all.slice(i * n, (i + 1) * n))
  }
  async setColumns(sample: string, names: string[], data: Float32Array[]) {
    const n = data.reduce((a, c) => a + c.length, 0)
    const buf = new Float32Array(n)
    let at = 0
    for (const c of data) {
      buf.set(c, at)
      at += c.length
    }
    const { value } = await this.call<{ new_params: ParamInfo[] }>(
      'set_columns',
      { sample, names },
      new Uint8Array(buf.buffer),
    )
    return value.new_params
  }
  async listParams(sample: string) {
    return (await this.call<{ params: ParamInfo[] }>('list_params', { sample })).value.params
  }
  async dropColumns(sample: string, names: string[]) {
    await this.call('drop_columns', { sample, names })
  }
  async runQc(req: Parameters<Engine['runQc']>[0]) {
    return (await this.call<Awaited<ReturnType<Engine['runQc']>>>('run_qc', req)).value
  }
  async beadNormalize(sample: string, config?: Record<string, unknown>) {
    return (await this.call<BeadNormResult>('bead_normalize', { sample, config })).value
  }
  async restoreColumns(sample: string) {
    await this.call('restore_columns', { sample })
  }
  async debarcode(req: DebarcodeRequest) {
    return (await this.call<DebarcodeResult>('debarcode', req)).value
  }
  async gaussianFilter(
    sample: string,
    opts?: { filter?: Record<string, unknown>; n_mad?: number },
  ) {
    return (
      await this.call<Awaited<ReturnType<Engine['gaussianFilter']>>>('gaussian_filter', {
        sample,
        ...opts,
      })
    ).value
  }
  async parseWsp(xml: Uint8Array) {
    return (await this.call<WspImport>('parse_wsp', {}, xml)).value
  }
  async parseGatingMl(xml: Uint8Array) {
    return (await this.call<WspImport>('parse_gatingml', {}, xml)).value
  }
  dispose() {
    this.t.dispose()
  }
}
