import { type ClusterSummaryView, categoricalColor, clip } from './lib'

/** Horizontal bars of cluster sizes (share of the events that were clustered). */
export function ClusterBars({
  summary,
  selected,
  onSelect,
  hidden = [],
  nEmpty = 0,
  showEmpty = false,
  onShowEmpty,
  names,
  unit = 'Cluster',
}: {
  summary: ClusterSummaryView
  selected: number | null
  onSelect: (c: number | null) => void
  /** Cluster ids (1-based) left out (near-empty clusters). */
  hidden?: number[]
  /** Near-empty clusters there are, shown or not. */
  nEmpty?: number
  showEmpty?: boolean
  onShowEmpty?: (show: boolean) => void
  /** Names of the cluster gates, by cluster id. */
  names?: ReadonlyMap<number, string> | undefined
  unit?: string
}) {
  const hide = new Set(hidden)
  const total = summary.counts.reduce((a, b) => a + b, 0) || 1
  const max = Math.max(1, ...summary.counts)
  return (
    <section className="fs-an-section" aria-label="Cluster sizes">
      <header className="fs-an-sechead">
        <h3>Cluster sizes</h3>
        <span className="fs-an-muted fs-num">{total.toLocaleString()} events</span>
        {nEmpty > 0 && onShowEmpty && (
          <button
            type="button"
            className="fs-an-link"
            data-testid="toggle-empty"
            onClick={() => onShowEmpty(!showEmpty)}
          >
            {showEmpty
              ? `Hide ${nEmpty} near-empty`
              : `Show ${nEmpty} near-empty ${unit.toLowerCase()}${nEmpty === 1 ? '' : 's'}`}
          </button>
        )}
      </header>
      <ul className="fs-an-bars">
        {summary.counts.map((c, i) => {
          const id = i + 1
          if (hide.has(id)) return null
          const name = names?.get(id)
          return (
            <li key={id}>
              <button
                type="button"
                className={`fs-an-barrow${names && names.size > 0 ? ' is-named' : ''}`}
                title={name ? `${unit} ${id}: ${name}` : undefined}
                aria-pressed={selected === id}
                onClick={() => onSelect(selected === id ? null : id)}
              >
                <span className="fs-an-barlabel fs-num">{id}</span>
                {names && names.size > 0 && (
                  <span className="fs-an-barname" data-testid="bar-name">
                    {name ? clip(name, 26) : ''}
                  </span>
                )}
                <span className="fs-an-bartrack">
                  <span
                    className="fs-an-barfill"
                    style={{ width: `${(100 * c) / max}%`, background: categoricalColor(i) }}
                  />
                </span>
                <span className="fs-an-barvalue fs-num">{`${c.toLocaleString()} · ${((100 * c) / total).toFixed(1)}%`}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
