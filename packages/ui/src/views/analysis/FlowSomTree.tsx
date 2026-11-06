import type { AnalysisResult } from '@flowstate/engine'
import { categoricalColor, clip } from './lib'

const SIZE = 420
const PAD = 30

type Som = NonNullable<AnalysisResult['flowsom']>

/** FlowSOM minimum spanning tree: node area = event count, colour = metacluster. */
export function FlowSomTree({
  som,
  selected,
  onSelect,
  names,
}: {
  som: Som
  /** Names of the cluster gates, by metacluster id. */
  names?: ReadonlyMap<number, string> | undefined
  selected: number | null
  onSelect: (metacluster: number | null) => void
}) {
  const maxCount = Math.max(1, ...som.node_counts)
  const pos = som.layout.map(
    ([x, y]) => [PAD + x * (SIZE - 2 * PAD), PAD + (1 - y) * (SIZE - 2 * PAD)] as const,
  )
  // one label per metacluster, at its largest node
  const anchors = new Map<number, number>()
  som.node_meta.forEach((m, i) => {
    const id = m + 1
    const cur = anchors.get(id)
    if (cur === undefined || (som.node_counts[i] ?? 0) > (som.node_counts[cur] ?? 0))
      anchors.set(id, i)
  })
  const radius = (n: number) => 4 + 14 * Math.sqrt(n / maxCount)
  return (
    <section className="fs-an-section" aria-label="FlowSOM tree">
      <header className="fs-an-sechead">
        <h3>FlowSOM tree</h3>
        <span className="fs-an-muted">
          {som.xdim} x {som.ydim} nodes, {new Set(som.node_meta).size} metaclusters
        </span>
      </header>
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="fs-an-tree"
        overflow="visible"
        role="img"
        aria-label="Minimum spanning tree of FlowSOM nodes"
        data-testid="flowsom-tree"
      >
        <title>Minimum spanning tree of FlowSOM nodes</title>
        {som.edges.map(([a, b]) => {
          const pa = pos[a]
          const pb = pos[b]
          if (!pa || !pb) return null
          return (
            <line
              key={`${a}-${b}`}
              x1={pa[0]}
              y1={pa[1]}
              x2={pb[0]}
              y2={pb[1]}
              className="fs-an-edge"
            />
          )
        })}
        {pos.map(([x, y], i) => {
          const meta = (som.node_meta[i] ?? 0) + 1
          const dim = selected !== null && selected !== meta
          return (
            // biome-ignore lint/a11y/useSemanticElements: SVG node as selection target
            <g
              key={`n${x}-${y}`}
              role="button"
              tabIndex={0}
              aria-pressed={selected === meta}
              aria-label={`Node ${i + 1}, metacluster ${meta}${names?.get(meta) ? ` (${names.get(meta)})` : ''}, ${som.node_counts[i] ?? 0} events`}
              className="fs-an-node"
              onClick={() => onSelect(selected === meta ? null : meta)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onSelect(selected === meta ? null : meta)
                }
              }}
            >
              <circle
                cx={x}
                cy={y}
                r={radius(som.node_counts[i] ?? 0)}
                fill={categoricalColor(meta - 1)}
                opacity={dim ? 0.2 : 0.92}
                className={selected === meta ? 'fs-an-node-sel' : undefined}
              />
              <title>{`Node ${i + 1}: metacluster ${meta}${names?.get(meta) ? ` (${names.get(meta)})` : ''}, ${(som.node_counts[i] ?? 0).toLocaleString()} events`}</title>
            </g>
          )
        })}
        {[...anchors].map(([id, i]) => {
          const p = pos[i]
          if (!p) return null
          const name = names?.get(id)
          const dim = selected !== null && selected !== id
          return (
            <text
              key={`l${id}`}
              x={p[0]}
              y={p[1] - radius(som.node_counts[i] ?? 0) - 3}
              textAnchor="middle"
              className="fs-an-treelabel"
              opacity={dim ? 0.35 : 1}
              data-testid="tree-label"
            >
              {name ? `${id} ${clip(name, 16)}` : id}
            </text>
          )
        })}
      </svg>
    </section>
  )
}
