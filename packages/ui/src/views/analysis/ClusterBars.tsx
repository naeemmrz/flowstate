import { type ClusterSummaryView, categoricalColor } from './lib'

/** Horizontal bars of cluster sizes (share of the events that were clustered). */
export function ClusterBars({
  summary,
  selected,
  onSelect,
}: {
  summary: ClusterSummaryView
  selected: number | null
  onSelect: (c: number | null) => void
}) {
  const total = summary.counts.reduce((a, b) => a + b, 0) || 1
  const max = Math.max(1, ...summary.counts)
  return (
    <section className="fs-an-section" aria-label="Cluster sizes">
      <header className="fs-an-sechead">
        <h3>Cluster sizes</h3>
        <span className="fs-an-muted fs-num">{total.toLocaleString()} events</span>
      </header>
      <ul className="fs-an-bars">
        {summary.counts.map((c, i) => {
          const id = i + 1
          return (
            <li key={id}>
              <button
                type="button"
                className="fs-an-barrow"
                aria-pressed={selected === id}
                onClick={() => onSelect(selected === id ? null : id)}
              >
                <span className="fs-an-barlabel fs-num">{id}</span>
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
