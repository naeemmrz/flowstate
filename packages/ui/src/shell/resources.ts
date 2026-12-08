/** What the status bar shows about memory and processor use. */
export interface ResourceReading {
  /** Memory the app uses (measured on the desktop, estimated from the loaded data in a browser), bytes. */
  usedBytes: number
  /** The most it can use: the computer's memory (desktop) or the budget of the browser engine that holds the samples. */
  limitBytes: number
  /** Processor use of the app, percent of the whole computer; null where a browser cannot tell. */
  cpu: number | null
  measured: boolean
}

export type Pressure = 'ok' | 'warn' | 'high'

/** Green below 70 % of the limit, amber to 90 %, red above. */
export function pressure(r: Pick<ResourceReading, 'usedBytes' | 'limitBytes'>): Pressure {
  const f = r.limitBytes > 0 ? r.usedBytes / r.limitBytes : 0
  return f >= 0.9 ? 'high' : f >= 0.7 ? 'warn' : 'ok'
}

/** Sizes in GB; `binary` uses 1024^3 bytes, which is what Windows and macOS report for memory. */
export function fmtGB(bytes: number, binary = false): string {
  const gb = bytes / (binary ? 1024 ** 3 : 1e9)
  return gb >= 10
    ? `${gb.toFixed(0)} GB`
    : gb >= 1
      ? `${gb.toFixed(2)} GB`
      : `${Math.round(bytes / (binary ? 1024 ** 2 : 1e6))} MB`
}

/** The memory of every tab of a window: each tab is a page of its own with its own engine. */
export const tabsTotal = (perTab: number[]): { n: number; bytes: number } => ({
  n: perTab.length,
  bytes: perTab.reduce((a, b) => a + b, 0),
})

/** Raw numbers of the desktop command `resource_usage`. */
export interface NativeResources {
  appBytes: number
  totalBytes: number
  availableBytes: number
  appCpu: number
  systemCpu: number
}

/** Pressure of the computer as a whole: how much of its memory is taken, by this app or anything else. */
export const systemPressure = (
  n: Pick<NativeResources, 'totalBytes' | 'availableBytes'>,
): Pressure => pressure({ usedBytes: n.totalBytes - n.availableBytes, limitBytes: n.totalBytes })

export function fromNative(n: NativeResources): ResourceReading & {
  systemCpu: number
  freeBytes: number
  level: Pressure
} {
  return {
    level: systemPressure(n),
    usedBytes: n.appBytes,
    limitBytes: n.totalBytes,
    cpu: Math.round(n.appCpu),
    measured: true,
    systemCpu: Math.round(n.systemCpu),
    freeBytes: n.availableBytes,
  }
}
