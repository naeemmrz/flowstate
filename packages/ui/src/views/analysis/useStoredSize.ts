import { useCallback, useState } from 'react'

/** A number kept in localStorage (a panel or plot size); falls back to `initial` without storage. */
export function useStoredSize(key: string, initial: number): [number, (n: number) => void] {
  const [v, setV] = useState(() => {
    try {
      const n = Number(localStorage.getItem(key))
      return Number.isFinite(n) && n > 0 ? n : initial
    } catch {
      return initial
    }
  })
  const set = useCallback(
    (n: number) => {
      setV(n)
      try {
        localStorage.setItem(key, String(n))
      } catch {
        // storage unavailable: the size lasts for this session
      }
    },
    [key],
  )
  return [v, set]
}
