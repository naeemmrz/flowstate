import type { WarningItem } from './warnings'
import { rawText } from './warnings'

/** One readable line per item; the raw importer text sits under a "Details" disclosure. */
export function WarningList({ items, label }: { items: WarningItem[]; label?: string }) {
  return (
    <ul className="fsx-warnlist" aria-label={label}>
      {items.map((it) => (
        <li key={`${it.sample ?? ''}|${it.summary}`} data-testid="warning-item">
          <span>{it.summary}</span>
          {rawText(it) !== it.summary && (
            <details className="fsx-warndetails">
              <summary>Details</summary>
              <pre data-testid="warning-raw">{rawText(it)}</pre>
            </details>
          )}
        </li>
      ))}
    </ul>
  )
}
