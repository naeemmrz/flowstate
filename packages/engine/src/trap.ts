/** Shown when a run dies because the browser engine's memory (wasm32, about 4 GB) ran out. */
export const OUT_OF_MEMORY_RUN =
  'The engine ran out of memory for this run: use fewer events or parameters.'
/** Same, for an engine call that is not an analysis run. */
export const OUT_OF_MEMORY =
  'The engine ran out of memory: remove samples or load fewer events, then try again.'

/**
 * The desktop's native engine stopped on an internal error (a panic) in a call: that tab's engine
 * state was dropped and a fresh one started, as the browser replaces a trapped worker.
 */
export const ENGINE_CRASHED =
  'The engine stopped on an internal error and was restarted; samples reload by themselves. Try again.'
/** Same, during an analysis run. */
export const ENGINE_CRASHED_RUN =
  'The engine stopped on an internal error during this run. Try again, or with other settings.'
/** A call that was waiting while another one crashed the engine. */
export const ENGINE_RESTARTED = 'The engine was restarted after an internal error; try again.'

/**
 * A wasm trap (an abort after a failed allocation shows as "unreachable") or the browser refusing
 * a large buffer. After one the module's state is unreliable: the instance must be replaced.
 */
export function isWasmTrap(e: unknown): boolean {
  const name = e instanceof Error ? e.name : ''
  const msg = e instanceof Error ? e.message : String(e)
  return (
    name === 'RuntimeError' ||
    /^(RuntimeError: )?(unreachable|memory access out of bounds|Aborted)/i.test(msg) ||
    /out of memory|Array buffer allocation failed|Invalid typed array length|Failed to allocate|Cannot allocate/i.test(
      msg,
    )
  )
}
