import type {
  AxisInfo,
  CompSpec,
  Dim,
  Gate,
  Hist1D,
  Hist2D,
  ParamInfo,
  PointsResult,
  SampleInfo,
  StatName,
  StatsResult,
  Tick,
  TransformSpec,
} from '@flowstate/schemas'

export interface RpcOut {
  json: string
  bin: Uint8Array
}

/** Raw transport: every engine call is `method + json + optional binary`. */
export interface Transport {
  readonly kind: 'wasm' | 'tauri' | 'fake'
  rpc(method: string, json: string, bin?: Uint8Array): Promise<RpcOut>
  engineVersion(): Promise<string>
  /** Stateless analysis fit off the main engine (see `analysis_fit`); absent = run in-process. */
  fit?(json: string, bin: Uint8Array, opts: AnalysisRunOptions): Promise<RpcOut>
  /** The engine was replaced after a crash (its samples are gone); returns an unsubscribe. */
  onRestart?(cb: () => void): () => void
  dispose(): void
}

export interface AnalysisRunOptions {
  /** Fraction done, 0..1. */
  onProgress?: (fraction: number) => void
  /** Abort to cancel the run (the fit worker is stopped). */
  signal?: AbortSignal
}

export interface AnalysisInput {
  sample: string
  gates: Gate[]
  population: string | null
  /** This sample's own channels for the run's `params` (same length and order); default: `params`. */
  params?: Dim[] | undefined
}
export type AnalysisKind = 'pca' | 'tsne' | 'umap' | 'kmeans' | 'flowsom' | 'phenograph'
export interface AnalysisRequest {
  kind: AnalysisKind
  name: string
  inputs: AnalysisInput[]
  params: Dim[]
  max_events_per_sample: number | null
  seed: number
  options: Record<string, unknown>
}
export interface AnalysisResult {
  columns: { sample: string; name: string }[]
  n_used: number
  /** Finite population events the run represents (all inputs); `n_used` of them were fitted. */
  n_total?: number
  /** Cluster labels were assigned to all `n_total` events (embeddings stay NaN outside the fit). */
  propagated?: boolean
  /** Features were scaled to ~[0, 1] per parameter (linear and transformed parameters mixed). */
  scaled?: boolean
  new_params: Record<string, ParamInfo[]>
  /** Fraction (0..1) of the total input variance per computed component. */
  explained_variance?: number[]
  modularity?: number
  flowsom?: {
    xdim: number
    ydim: number
    layout: [number, number][]
    node_counts: number[]
    node_meta: number[]
    edges: [number, number, number][]
  }
  clusters?: { n: number; counts: number[]; medians: number[]; mem: number[]; d: number }
}
export interface QcReport {
  n_events: number
  n_removed: number
  by_reason: Record<string, number>
  flow_rate: { bin_centers: number[]; rates: number[] }
  signal_bin_centers: number[]
  channel_medians: Record<string, number[]>
  flagged_bins: {
    reason: string
    bin: number
    start_s: number
    end_s: number
    n_events: number
    /** Channels responsible for a signal (drift) flag; absent in older reports. */
    channels?: string[]
  }[]
  warnings: string[]
}

export interface BeadNormResult {
  report: {
    bead_channels: string[]
    n_beads: number
    n_bead_doublets: number
    slopes_over_time: [number, number][]
    baseline: number[]
    bead_threshold: number
  }
  corrected: string[]
}
export interface DebarcodeRequest {
  sample: string
  key: { n: number; m: number } | { rows: number[][] }
  channels: string[]
  cofactor?: number
  sep_cutoff?: number
  mahal_cutoff?: number
}
export interface DebarcodeResult {
  counts: number[]
  yields: number[]
  sep_cutoff: number
  mahal_cutoff: number
  n_barcodes: number
  /** Whether the channels look like barcode channels (bimodal, clear per-event separation). */
  quality?: {
    channel_bimodality: number[]
    median_separation: number
    low_separation_fraction: number
    looks_barcoded: boolean
    warnings: string[]
  }
}
/** Imported FlowJo workspace / Gating-ML (see docs/engineering/wsp-format.md). */
export interface WspImport {
  format: string
  workspace_name: string
  flowjo_version: string | null
  samples: {
    name: string
    uri?: string | null
    keywords: Record<string, string>
    groups?: string[]
    compensation?: CompSpec | null
    transforms: Record<string, TransformSpec>
    gates: { id?: string; name?: string; gate?: Gate; [k: string]: unknown }[]
    counts: Record<string, number>
    [k: string]: unknown
  }[]
  groups: { name: string; samples: string[] }[]
  warnings: string[]
}

export interface Hist2DRequest {
  sample: string
  x: Dim
  y: Dim
  x_range: [number, number]
  y_range: [number, number]
  bins: [number, number]
  gates: Gate[]
  population: string | null
}
export interface Hist1DRequest {
  sample: string
  x: Dim
  range: [number, number]
  bins: number
  gates: Gate[]
  population: string | null
}
export interface PointsRequest {
  sample: string
  x: Dim
  y: Dim
  gates: Gate[]
  population: string | null
  max_points: number
  seed: number
}
export interface AutoCompRequest {
  /** Single-stain controls: engine sample id + the detector (param name) it stains. */
  controls: { sample: string; detector: string }[]
  unstained: string | null
}
/** What one single-stain control contributed to a computed matrix (events counted after saturated ones are left out). */
export interface AutoCompControl {
  detector: string
  events: number
  /** Events left out because a detector sat at the top of its range. */
  saturated: number
  positive: number
  negative: number
  threshold: number
  pos_median: number
  neg_median: number
}
export type AutoCompResult = CompSpec & { controls?: AutoCompControl[] }
export interface StatsRequest {
  sample: string
  gates: Gate[]
  populations: (string | null)[]
  params: Dim[]
  /**
   * `geomean_n`: events > 0 (what the geometric mean is taken over); `n_finite`: finite events;
   * `p0.1` and `p99.9`: the range nearly every event lies in (axis fitting).
   */
  stats: (StatName | 'geomean_n' | 'n_finite' | 'p0.1' | 'p99.9')[]
  space: 'raw' | 'scale'
}

export interface LoadOptions {
  every?: number
  onProgress?: (fraction: number) => void
}

/** Random access to the bytes of a file (a `File`, or chunks in the project store). */
export interface ByteSource {
  size: number
  /** Bytes `[begin, end)`. */
  read(begin: number, end: number): Promise<Uint8Array>
}

/**
 * The one interface the UI talks to. `WasmEngine` (browser, Worker) and `TauriEngine` (desktop,
 * native) both implement the same `Transport`; the UI never knows which it has.
 */
export interface Engine {
  readonly kind: 'wasm' | 'tauri' | 'fake'
  /** The engine was replaced after a crash (loaded samples are gone); returns an unsubscribe. */
  onRestart?(cb: () => void): () => void
  engineVersion(): Promise<string>
  hello(name: string): Promise<string>
  loadFcs(name: string, bytes: Uint8Array): Promise<SampleInfo>
  /**
   * Load an FCS file piece by piece, so the whole file never sits in memory next to its decoded
   * events. `every` keeps every n-th event only; `onProgress` gets the fraction of the file read.
   */
  loadFcsFrom?(name: string, src: ByteSource, opts?: LoadOptions): Promise<SampleInfo>
  unloadSample(sample: string): Promise<void>
  setCompensation(sample: string, comp: CompSpec | null): Promise<void>
  evaluate(
    sample: string,
    gates: Gate[],
  ): Promise<{ total: number; counts: Record<string, number> }>
  hist2d(req: Hist2DRequest): Promise<Hist2D>
  hist1d(req: Hist1DRequest): Promise<Hist1D>
  points(req: PointsRequest): Promise<PointsResult>
  stats(req: StatsRequest): Promise<StatsResult>
  axisInfo(transform: TransformSpec, paramRange: number): Promise<AxisInfo>
  axisTicks(transform: TransformSpec, range: [number, number]): Promise<Tick[]>
  convert(transform: TransformSpec, values: number[], inverse: boolean): Promise<number[]>
  autoComp(req: AutoCompRequest): Promise<AutoCompResult>
  exportEvents(req: {
    sample: string
    gates: Gate[]
    population: string | null
    format: 'fcs' | 'csv'
    compensated: boolean
    /** Written to `$FIL` of an FCS export (the source name moves to `$ORIGINALFILE`). */
    file_name?: string
    /** CSV: keep Time in raw ticks (default: seconds, using $TIMESTEP). */
    time_as_ticks?: boolean
  }): Promise<Uint8Array>
  runAnalysis(req: AnalysisRequest, opts?: AnalysisRunOptions): Promise<AnalysisResult>
  /** Raw values of (derived) columns, one `Float32Array(n_events)` per name. */
  getColumns(sample: string, names: string[]): Promise<Float32Array[]>
  /** Write cached derived columns back; returns their parameter info. */
  setColumns(sample: string, names: string[], data: Float32Array[]): Promise<ParamInfo[]>
  listParams(sample: string): Promise<ParamInfo[]>
  dropColumns(sample: string, names: string[]): Promise<void>
  runQc(req: {
    sample: string
    params?: Record<string, unknown>
    name?: string
  }): Promise<{ name: string; report: QcReport; param: ParamInfo | null }>
  beadNormalize(sample: string, config?: Record<string, unknown>): Promise<BeadNormResult>
  restoreColumns(sample: string): Promise<void>
  debarcode(req: DebarcodeRequest): Promise<DebarcodeResult>
  gaussianFilter(
    sample: string,
    opts?: { filter?: Record<string, unknown>; n_mad?: number },
  ): Promise<{ filter: Record<string, [number, number] | null>; n_keep: number }>
  parseWsp(xml: Uint8Array): Promise<WspImport>
  parseGatingMl(xml: Uint8Array): Promise<WspImport>
  dispose(): void
}

export interface EngineCapabilities {
  crossOriginIsolated: boolean
  hardwareConcurrency: number
  webgpu: boolean
  opfs: boolean
}
