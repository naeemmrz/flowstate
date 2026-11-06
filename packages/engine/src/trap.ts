/** Shown when a run dies because the browser engine's memory (wasm32, about 4 GB) ran out. */
export const OUT_OF_MEMORY_RUN =
  'The engine ran out of memory for this run: use fewer events or parameters.'
/** Same, for an engine call that is not an analysis run. */
export const OUT_OF_MEMORY =
  'The engine ran out of memory: remove samples or load fewer events, then try again.'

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
