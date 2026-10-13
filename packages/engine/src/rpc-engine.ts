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
import type {
  AnalysisRequest,
  AnalysisResult,
  AutoCompRequest,
  BeadNormResult,
  DebarcodeRequest,
  DebarcodeResult,
  Engine,
  Hist1DRequest,
  Hist2DRequest,
  PointsRequest,
  StatsRequest,
  Transport,
  WspImport,
} from './types'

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
    return (await this.call<CompSpec>('auto_comp', req)).value
  }
  async exportEvents(req: Parameters<Engine['exportEvents']>[0]) {
    return (await this.call('export_events', req)).bin
  }
  async runAnalysis(req: AnalysisRequest) {
    return (await this.call<AnalysisResult>('run_analysis', req)).value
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
