import type { Dim } from '@flowstate/schemas'
import {
  findByPath,
  type GroupDoc,
  gatePath,
  newId,
  pathText,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { AlertTriangle, Download } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useState } from 'react'
import { downloadBlob } from '../../export/download'
import { rerunAnalysis } from '../../runtime/steps'
import {
  selectedGateAtom,
  selectedPopAtom,
  selectedSampleAtom,
  toastAtom,
  viewAtom,
} from '../../shell/atoms'
import { PanelResizer } from '../../shell/PanelResizer'
import { clusterSelectedAtom, runSelectedAtom } from './atoms'
import { ClusterBars } from './ClusterBars'
import { Compare } from './Compare'
import { Differential } from './Differential'
import { EmbeddingPlot } from './EmbeddingPlot'
import { FlowSomTree } from './FlowSomTree'
import { Heatmap } from './Heatmap'
import {
  addMerge,
  clusterGates,
  clusterNames,
  clusterPhenotypes,
  clusterSummary,
  engineMessage,
  kindMeta,
  mergingTableCsv,
  parseMergingTable,
  planMergingTable,
  populationOptions,
  shortMarker,
  similarPairs,
  specFromStep,
  stepKind,
  tinyClusters,
  zscoreColumns,
} from './lib'
import { RunProgress } from './RunProgress'
import { paramLabelMap, runCoverage } from './results'
import type { Run } from './useRuns'
import { useStoredSize } from './useStoredSize'

/** Results of one run: embedding with selection to gates, cluster heatmap, sizes, tree, per-sample frequencies. */
export function Explorer({ run, allRuns }: { run: Run; allRuns: Run[] }) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [clusterSel, setClusterSel] = useAtom(clusterSelectedAtom)
  const setToast = useSetAtom(toastAtom)
  const setView = useSetAtom(viewAtom)
  const setSelSample = useSetAtom(selectedSampleAtom)
  const setSelPop = useSetAtom(selectedPopAtom)
  const setSelGate = useSetAtom(selectedGateAtom)
  /** Parent of new cluster gates in the first sample's group; undefined: the run's population. */
  const [parent, setParent] = useState<string | null | undefined>(undefined)
  const [madeIds, setMadeIds] = useState<string[]>([])
  const [made, setMade] = useState<{ added: number; kept: number; skipped: number } | null>(null)
  const [showEmpty, setShowEmpty] = useState(false)
  const [sideW, setSideW] = useStoredSize('fs.an.sideW', 440)
  const [mergeSel, setMergeSel] = useState<number[]>([])
  const [mergeError, setMergeError] = useState<string | null>(null)
  /** What a merge in progress is doing (the run is computed again), for the results panel. */
  const [merging, setMerging] = useState<string | null>(null)
  const [tableText, setTableText] = useState<string | null>(null)
  const [tableNote, setTableNote] = useState<{ error: boolean; text: string } | null>(null)
  const setRunSelected = useSetAtom(runSelectedAtom)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the run changes
  useEffect(() => {
    setMadeIds([])
    setMade(null)
    setParent(undefined)
    setMergeSel([])
    setMergeError(null)
    setClusterSel(null)
  }, [run.step.id])

  const kind = stepKind(run.step)
  const clusterColumn = run.columns?.cluster ?? null
  const rawNames = useMemo(
    () => (clusterColumn ? clusterNames(doc.groups, run.step.id, clusterColumn) : undefined),
    [doc.groups, run.step.id, clusterColumn],
  )
  const summary = clusterSummary(run.result ?? undefined)
  const merges = ((run.step.request as { options?: { merge?: number[][] } }).options?.merge ??
    []) as number[][]
  // ids folded into another cluster by a merge: always empty, never shown or gated
  const mergedAway = new Set(merges.flatMap((g) => g.slice(1)))
  const tiny = summary ? tinyClusters(summary.counts).filter((c) => !mergedAway.has(c)) : []
  const hidden = [...mergedAway, ...(showEmpty ? [] : tiny)]
  // a selection that no longer exists (merged away, beyond the cluster count) is dropped
  const staleSel =
    clusterSel !== null &&
    summary !== null &&
    (clusterSel > summary.n || mergedAway.has(clusterSel))
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the flag matters
  useEffect(() => {
    if (staleSel) setClusterSel(null)
  }, [staleSel])
  const unitWord = kind === 'flowsom' ? 'metacluster' : 'cluster'
  const Unit = kind === 'flowsom' ? 'Metacluster' : 'Cluster'
  // A merged cluster keeps the gate of its lowest id; a name made from that cluster's phenotype
  // (MC2 CD3+ ...) or the default one does not describe the merge, so it reads "MC2+3". A name the
  // user typed stays.
  const mergeKey = JSON.stringify(merges)
  // biome-ignore lint/correctness/useExhaustiveDependencies: mergeKey encodes merges
  const cnames = useMemo(() => {
    if (!rawNames || merges.length === 0) return rawNames
    const out = new Map(rawNames)
    const ab = kind === 'flowsom' ? 'MC' : 'C'
    for (const g of merges) {
      const lead = g[0]
      if (lead === undefined) continue
      const nm = out.get(lead)
      if (nm === undefined || /(^|· )(MC|C)\d+( |$)/.test(nm)) out.set(lead, `${ab}${g.join('+')}`)
    }
    return out
  }, [rawNames, mergeKey, kind])
  // bars and legend: once some clusters have names, the others show their default one
  const fullNames = useMemo(() => {
    if (!cnames || cnames.size === 0 || !summary) return cnames
    const out = new Map(cnames)
    for (let id = 1; id <= summary.n; id++) if (!out.has(id)) out.set(id, `${Unit} ${id}`)
    return out
  }, [cnames, summary, Unit])
  const similar = summary ? similarPairs(summary.medians, summary.n, summary.d, summary.counts) : []

  /**
   * Re-run with `next` merges recorded (one undo step; gates of the clusters folded away go, the
   * others are kept). Returns the new run's id, or null when it stopped.
   */
  const runMerge = async (
    next: number[][],
    drop: number[],
    label: string,
    status: string,
  ): Promise<string | null> => {
    setMergeError(null)
    setMerging(status)
    const spec = specFromStep(run.step)
    const name = run.step.name
    try {
      const id = await rerunAnalysis(
        run.step.id,
        { ...spec, options: { ...spec.options, merge: next } },
        (sid) => setRunSelected(sid),
        `${label} of ${name}`,
        { dropClusters: drop, keepTime: true },
      )
      setRunSelected(id)
      setClusterSel(null)
      return id
    } catch (e) {
      const msg = engineMessage(e instanceof Error ? e.message : String(e))
      // this view may already show the stopped run: say it where it stays visible
      if (useWorkspace.getState().doc.steps[run.step.id]) {
        setRunSelected(run.step.id)
        setToast({
          id: Date.now(),
          text: `Merge of ${name} stopped: ${msg} The previous run was kept.`,
        })
      } else setMergeError(msg)
      return null
    } finally {
      setMerging(null)
    }
  }
  /** Merge the chosen clusters into the lowest id. */
  const merge = async (ids: number[]) => {
    if (ids.length < 2) return
    const sorted = [...ids].sort((a, b) => a - b)
    const id = await runMerge(
      addMerge(merges, sorted),
      sorted.slice(1),
      `Merge ${unitWord}s ${sorted.join(', ')}`,
      `Merging ${unitWord}s ${sorted.join(', ')}`,
    )
    if (id)
      setToast({
        id: Date.now(),
        text: `${Unit}s ${sorted.join(', ')} merged into ${Unit.toLowerCase()} ${sorted[0]}.`,
      })
  }
  /**
   * Apply a merging table (`cluster,population`): one re-run with every merge it implies, then the
   * cluster gates of the populations take their names (a second undo step).
   */
  const applyTable = async (text: string) => {
    if (!summary || !clusterColumn) return
    setTableNote(null)
    const parsed = parseMergingTable(text)
    if ('error' in parsed) return setTableNote({ error: true, text: parsed.error })
    const plan = planMergingTable(parsed.rows, summary.n, merges)
    if ('error' in plan) return setTableNote({ error: true, text: plan.error })
    let stepId: string | null = run.step.id
    if (plan.added.length > 0)
      stepId = await runMerge(
        plan.merges,
        plan.added.flatMap((g) => g.slice(1)),
        'Apply merging table',
        `Merging ${plan.added.map((g) => g.join('+')).join(', ')}`,
      )
    if (!stepId) return
    const doc = useWorkspace.getState().doc
    const key = `merge-table-names-${newId()}`
    let renamed = 0
    const unnamed = new Set(plan.names.keys())
    for (const g of Object.values(doc.groups))
      for (const x of Object.values(g.gates)) {
        if (x.stepId !== stepId || x.dims[0]?.param !== clusterColumn) continue
        const c = clusterIdOf(x)
        const name = c === null ? undefined : plan.names.get(c)
        if (c === null || name === undefined) continue
        unnamed.delete(c)
        if (x.name === name) continue
        dispatch({ type: 'updateGate', groupId: g.id, gateId: x.id, patch: { name } }, key, {
          label: 'Name clusters from the merging table',
        })
        renamed++
      }
    const merged = plan.added.length
    setTableNote({
      error: false,
      text:
        `${merged ? `${merged} merge${merged === 1 ? '' : 's'} made` : 'No merge needed'}; ` +
        `${renamed} cluster gate${renamed === 1 ? '' : 's'} renamed.` +
        (unnamed.size > 0
          ? ` ${unnamed.size} population${unnamed.size === 1 ? ' has' : 's have'} no cluster gate yet: Make gates from clusters, then apply the table again to name them.`
          : ''),
    })
  }
  const exportTable = () => {
    if (!summary) return
    const csv = mergingTableCsv(summary.n, merges, cnames, kind === 'flowsom' ? 'MC' : 'C')
    downloadBlob(`${run.step.name}_merging_table.csv`, new Blob([csv], { type: 'text/csv' }))
  }
  const markers = (run.step.request as { params?: Dim[] }).params?.map((d) => d.param) ?? []
  const labels = useMemo(
    () => paramLabelMap(run.step.sampleIds.flatMap((id) => doc.samples[id] ?? [])),
    [run.step.sampleIds, doc.samples],
  )
  const markerLabels = markers.map((m) => labels[m] ?? m)

  const derived = useMemo(() => {
    const s = new Set<string>()
    for (const id of doc.stepOrder) for (const c of doc.steps[id]?.columns ?? []) s.add(c)
    return s
  }, [doc.stepOrder, doc.steps])
  // names of every run's cluster gates, by cluster column: an embedding coloured by a FlowSOM run's
  // metaclusters shows the population names, as the heatmap and bars do
  const namesByColumn = useMemo(() => {
    const m = new Map<string, ReadonlyMap<number, string>>()
    for (const r of allRuns) {
      const col = r.columns?.cluster
      if (!col || r.step.id === run.step.id) continue
      const n = clusterNames(doc.groups, r.step.id, col)
      if (n.size > 0) m.set(col, n)
    }
    return m
  }, [allRuns, doc.groups, run.step.id])
  const clusterColumns = useMemo(() => {
    const s = new Set<string>(['Barcode'])
    for (const r of allRuns) if (r.columns?.cluster) s.add(r.columns.cluster)
    return s
  }, [allRuns])

  const sampleIds = run.step.sampleIds.filter((id) => doc.samples[id])
  const refId = sampleIds[0] ?? ''
  const group = doc.groups[doc.samples[refId]?.groupId ?? '']
  const popOpts = populationOptions(group)
  // groups the run covers, the first sample's group first
  const runGroups = [
    ...new Set(sampleIds.map((id) => doc.samples[id]?.groupId ?? '').filter((g) => doc.groups[g])),
  ].flatMap((g) => (doc.groups[g] ? [doc.groups[g] as GroupDoc] : []))
  // the population the run was computed on, by path in the first sample's group
  const inputs = (run.step.request as { inputs?: { sample: string; population: string | null }[] })
    .inputs
  const runPop = inputs?.find((i) => i.sample === refId)?.population ?? null
  const runPath = runPop && group ? gatePath(group.gates, runPop) : []
  const runParent =
    group && runPath.length ? findByPath(group.gates, runPath, group.gateOrder) : null
  const parentId = parent === undefined ? runParent : parent
  const gating = (gateId: string | undefined) => {
    setSelSample(refId)
    if (gateId) {
      setSelPop(gateId)
      setSelGate(gateId)
    }
    setView('gating')
  }

  /** Input markers of a cluster (0-based) ranked by |MEM| (z-score of medians without MEM). */
  const topMarkers = (cluster: number): string[] => {
    if (!summary) return []
    const d = summary.d
    const hasMem = summary.mem.length === summary.n * d && summary.mem.some((v) => v !== 0)
    const z = hasMem ? null : zscoreColumns(summary.medians, summary.n, d)
    const score = (j: number) => Math.abs((hasMem ? summary.mem : (z ?? []))[cluster * d + j] ?? 0)
    return markers
      .map((m, j) => ({ m, s: score(j) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.m)
  }
  const clusterIdOf = (g: { shape: { kind: string; x?: unknown } }): number | null => {
    if (g.shape.kind !== 'range') return null
    const [lo, hi] = g.shape.x as [number | null, number | null]
    return lo === null || hi === null ? null : Math.round((lo + hi) / 2)
  }

  const makeGates = (only?: number[]) => {
    if (!summary || !clusterColumn || !group) return
    // the chosen parent, found by path in every group the run covers
    const path = parentId ? gatePath(group.gates, parentId) : []
    const phenotypes = clusterPhenotypes(summary, markerLabels.map(shortMarker))
    const key = `cluster-gates-${newId()}`
    const label = only ? `Gate ${unitWord} ${only.join(', ')}` : 'Make gates from clusters'
    const missing: string[] = []
    const done: string[] = []
    let ids: string[] = []
    let nAdd = 0
    let nUpdate = 0
    for (const g of runGroups) {
      const pid = path.length ? findByPath(g.gates, path, g.gateOrder) : null
      if (path.length && !pid) {
        missing.push(g.name)
        continue
      }
      const plan = clusterGates({
        column: clusterColumn,
        runName: run.step.name,
        n: summary.n,
        parent: pid,
        existing: Object.values(g.gates),
        makeId: newId,
        unit: kind === 'flowsom' ? 'Metacluster' : 'Cluster',
        phenotypes,
        stepId: run.step.id,
        ...(only ? { only } : { skip: [...tiny, ...mergedAway] }),
      })
      // one undo step for the whole batch
      if (plan.add.length)
        dispatch({ type: 'addGates', groupId: g.id, gates: plan.add }, key, { label })
      for (const u of plan.update) {
        dispatch(
          {
            type: 'updateGate',
            groupId: g.id,
            gateId: u.id,
            patch: { name: u.name, shape: u.shape, ...(u.color ? { color: u.color } : {}) },
          },
          key,
          { label },
        )
      }
      // a cluster gate opens on its two most distinctive markers, not on the cluster-id parameter
      const ref = sampleIds.find((id) => doc.samples[id]?.groupId === g.id) ?? refId
      for (const a of plan.add) {
        const c = clusterIdOf(a)
        const axes = c !== null ? topMarkers(c - 1) : []
        const [x, y] = axes
        if (!x || !y || g.views[a.id]) continue
        dispatch(
          {
            type: 'setView',
            groupId: g.id,
            popKey: a.id,
            view: {
              x: { param: x, transform: transformFor(doc, ref, x) },
              y: { param: y, transform: transformFor(doc, ref, y) },
              kind: 'density',
              xRange: null,
              yRange: null,
            },
          },
          key,
          { label },
        )
      }
      if (g.id === group.id) ids = plan.ids
      nAdd += plan.add.length
      nUpdate += plan.update.length
      done.push(g.name)
    }
    setMadeIds(ids)
    const total = done.length ? (only?.length ?? summary.n - tiny.length - mergedAway.size) : 0
    const nOld = Math.max(0, total * done.length - nAdd)
    const plural = (k: number) => (k === 1 ? '' : 's')
    const skipped = only ? 0 : tiny.length
    setMade({ added: nAdd, kept: nOld, skipped })
    const where = path.length ? ` inside ${pathText(path)}` : ''
    const groups = done.length
      ? ` in ${done.length === 1 ? 'group' : 'groups'} ${done.join(', ')}${where}`
      : ''
    const miss = missing.length
      ? ` Not made in ${missing.join(', ')}: ${pathText(path)} does not exist there.`
      : ''
    setToast({
      id: Date.now(),
      text:
        (nAdd > 0
          ? `${nAdd} cluster gate${plural(nAdd)} created${groups}${nOld ? `, ${nOld} already existed` : ''}. Find them in the Gating view.`
          : done.length
            ? `The ${nOld} cluster gate${plural(nOld)}${groups} already exist${nOld === 1 ? 's' : ''}; ${nUpdate ? 'names updated' : 'nothing to change'}.`
            : 'No cluster gates were made.') + miss,
    })
  }

  if (run.status !== 'ready' || !run.result || !kind) {
    return (
      <section className="fs-an-section" aria-label="Results">
        {merging && run.status !== 'error' && (
          <p className="fs-hint" role="status" data-testid="merge-progress">
            {merging}: the run is computed again with the merge (on a large run this takes a few
            seconds).
          </p>
        )}
        {run.status === 'error' ? (
          <p className="fs-hint">{`This run failed: ${engineMessage(run.error ?? 'unknown error')}`}</p>
        ) : run.status === 'running' || run.status === 'pending' ? (
          <RunProgress stepId={run.step.id} name={run.step.name} />
        ) : (
          <p className="fs-hint">Waiting for the run to finish…</p>
        )}
      </section>
    )
  }

  const meta = kindMeta(kind)
  const cov = runCoverage(run.result)
  const ev = run.result.explained_variance
  const evTotal = ev?.reduce((a, b) => a + b, 0) ?? 0
  return (
    <section className="fs-an-explorer" aria-label={`Results of ${run.step.name}`}>
      <header className="fs-an-sechead">
        <h2>{run.step.name}</h2>
        <span className="fs-an-muted" data-testid="run-coverage">
          {meta.title} ·{' '}
          {cov.subsampled
            ? `computed on ${cov.used.toLocaleString()} of ${cov.total.toLocaleString()} events`
            : `${cov.used.toLocaleString()} events`}
          {cov.subsampled &&
            cov.propagated &&
            (kind === 'pca' ? ' (projected onto all events)' : ' (labels assigned to all events)')}
          {cov.subsampled &&
            !cov.propagated &&
            meta.embedding &&
            ' (other events have no embedding values)'}{' '}
          · {sampleIds.length} sample{sampleIds.length === 1 ? '' : 's'}
        </span>
        {clusterSel !== null && !staleSel && summary && (
          <span className="fs-an-selchip" role="status" data-testid="cluster-chip">
            {`Showing ${unitWord} ${clusterSel}${cnames?.get(clusterSel) ? ` · ${cnames.get(clusterSel)}` : ''}`}
            <button
              type="button"
              className="fs-an-link"
              data-testid="cluster-chip-clear"
              onClick={() => setClusterSel(null)}
            >
              clear
            </button>
          </span>
        )}
      </header>

      <div
        className={summary || run.result.flowsom || ev ? 'fs-an-grid' : 'fs-an-grid is-single'}
        style={{ '--an-side': `${sideW}px` } as CSSProperties}
      >
        <EmbeddingPlot
          run={run}
          derived={derived}
          clusterColumns={clusterColumns}
          labels={labels}
          clusterNames={fullNames}
          namesByColumn={namesByColumn}
        />

        {(summary || run.result.flowsom || ev) && (
          <PanelResizer
            side="right"
            inline
            width={sideW}
            onChange={setSideW}
            min={260}
            max={900}
            reset={420}
            label="Resize results panel"
          />
        )}

        {(summary || run.result.flowsom || ev) && (
          <div className="fs-an-side">
            {clusterColumn && summary && (
              <section className="fs-an-section" aria-label="Gates from clusters">
                <header className="fs-an-sechead">
                  <h3>Gates from clusters</h3>
                </header>
                <label className="fs-an-field-inline">
                  <span>Inside</span>
                  <select
                    className="fs-an-select"
                    aria-label="Parent population for cluster gates"
                    value={parentId ?? ''}
                    onChange={(e) => setParent(e.target.value || null)}
                  >
                    {popOpts.map((o) => (
                      <option key={o.id ?? 'all'} value={o.id ?? ''}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="fs-an-rowbtns">
                  <button
                    type="button"
                    className="fs-an-btn fs-an-btn-primary"
                    onClick={() => makeGates()}
                  >
                    Make gates from clusters
                  </button>
                  <button
                    type="button"
                    className="fs-an-btn"
                    disabled={clusterSel === null}
                    onClick={() => clusterSel !== null && makeGates([clusterSel])}
                  >
                    {clusterSel === null ? 'Gate selected cluster' : `Gate cluster ${clusterSel}`}
                  </button>
                </div>
                {tiny.length > 0 && (
                  <p className="fs-an-warn" role="note" data-testid="tiny-clusters">
                    <AlertTriangle size={14} aria-hidden /> {tiny.length} {unitWord}
                    {tiny.length === 1 ? ' holds' : 's hold'} &lt; 0.1% of events (
                    {tiny
                      .map((i) => `${kind === 'flowsom' ? 'Metacluster' : 'Cluster'} ${i}`)
                      .join(', ')}
                    ). {tiny.length === 1 ? 'It is' : 'They are'} skipped when making gates from
                    clusters; consider fewer {unitWord}s.
                  </p>
                )}
                <p className="fs-hint">
                  One gate per cluster on the {run.step.name} parameter. They appear in the Gating
                  view and in tables. Clicking again updates the same gates instead of adding
                  copies.
                </p>
                {madeIds.length > 0 && made && (
                  <p className="fs-an-ok" role="status">
                    {made.added > 0
                      ? `${made.added} gate${made.added === 1 ? '' : 's'} added${made.kept ? `, ${made.kept} already present` : ''}.`
                      : `${made.kept} gate${made.kept === 1 ? '' : 's'} already present; updated.`}{' '}
                    {made.skipped > 0 &&
                      `${made.skipped} near-empty ${unitWord}${made.skipped === 1 ? '' : 's'} (< 0.1% of events) skipped. `}
                    <button type="button" className="fs-an-link" onClick={() => gating(madeIds[0])}>
                      Show in Gating
                    </button>
                  </p>
                )}
              </section>
            )}
            {clusterColumn && summary && (
              <section className="fs-an-section" aria-label={`Merge ${unitWord}s`}>
                <header className="fs-an-sechead">
                  <h3>Merge {unitWord}s</h3>
                </header>
                {similar.length > 0 && (
                  <p className="fs-an-warn" role="note" data-testid="similar-clusters">
                    <AlertTriangle size={14} aria-hidden />
                    <span>
                      {similar
                        .slice(0, 3)
                        .map(([a, b]) => `${a} and ${b}`)
                        .join('; ')}{' '}
                      have very similar phenotypes: possibly one population split in two.{' '}
                      <button
                        type="button"
                        className="fs-an-link"
                        style={{ whiteSpace: 'nowrap' }}
                        onClick={() => setMergeSel(similar[0] ?? [])}
                      >
                        Select {similar[0]?.join(' and ')}
                      </button>
                    </span>
                  </p>
                )}
                <fieldset className="fs-an-plainset fs-an-mergeset">
                  <legend className="fs-sr">{`${Unit}s to merge`}</legend>
                  {summary.counts.map((c, i) => {
                    const id = i + 1
                    if (c === 0 || hidden.includes(id)) return null
                    return (
                      <label key={id} className="fs-an-check" title={cnames?.get(id)}>
                        <input
                          type="checkbox"
                          aria-label={`${Unit} ${id}`}
                          checked={mergeSel.includes(id)}
                          onChange={(e) =>
                            setMergeSel((m) =>
                              e.target.checked ? [...m, id] : m.filter((x) => x !== id),
                            )
                          }
                        />
                        <span className="fs-num">{id}</span>
                      </label>
                    )
                  })}
                </fieldset>
                <div className="fs-an-rowbtns">
                  <button
                    type="button"
                    className="fs-an-btn"
                    disabled={mergeSel.length < 2}
                    onClick={() => void merge(mergeSel)}
                  >
                    {mergeSel.length < 2
                      ? `Merge ${unitWord}s`
                      : `Merge ${unitWord}s ${[...mergeSel].sort((a, b) => a - b).join(', ')}`}
                  </button>
                </div>
                {mergeError && (
                  <p className="fs-an-error" role="alert">
                    {mergeError}
                  </p>
                )}
                {merging && (
                  <p className="fs-hint" role="status" data-testid="merge-progress">
                    {merging}: the run is computed again with the merge…
                  </p>
                )}
                <div className="fs-an-rowbtns">
                  <button
                    type="button"
                    className="fs-an-btn"
                    aria-expanded={tableText !== null}
                    onClick={() => setTableText((t) => (t === null ? '' : null))}
                    title="Merge and name clusters from a two-column table (cluster, population), as CATALYST's merging table"
                  >
                    Merging table…
                  </button>
                  <button
                    type="button"
                    className="fs-an-btn"
                    onClick={exportTable}
                    title="Save the current merges and names as cluster,population (CSV)"
                  >
                    <Download size={14} /> Export merging table
                  </button>
                </div>
                {tableText !== null && (
                  <div className="fs-an-mergetable" data-testid="merging-table">
                    <textarea
                      className="fs-an-input"
                      aria-label="Merging table"
                      rows={6}
                      placeholder={'original_cluster,new_cluster\n1,B cells\n2,B cells\n3,NK cells'}
                      value={tableText}
                      onChange={(e) => setTableText(e.target.value)}
                    />
                    <div className="fs-an-rowbtns">
                      <label className="fs-an-btn">
                        Load file…
                        <input
                          type="file"
                          accept=".csv,.tsv,.txt,text/csv,text/plain"
                          className="fs-sr"
                          aria-label="Load a merging table file"
                          onChange={(e) => {
                            const f = e.target.files?.[0]
                            e.target.value = ''
                            if (f) void f.text().then(setTableText)
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="fs-an-btn fs-an-btn-primary"
                        disabled={!tableText.trim() || merging !== null}
                        onClick={() => void applyTable(tableText)}
                      >
                        Apply table
                      </button>
                    </div>
                  </div>
                )}
                {tableNote && (
                  <p
                    className={tableNote.error ? 'fs-an-error' : 'fs-an-ok'}
                    role={tableNote.error ? 'alert' : 'status'}
                    data-testid="merging-table-note"
                  >
                    {tableNote.text}
                  </p>
                )}
                <p className="fs-hint">
                  Merged {unitWord}s take the lowest id, whose gate is kept; gates of the others are
                  removed. One undo restores the split.
                  {kind === 'phenograph' &&
                    ' PhenoGraph can split one large uniform population in two; a lower resolution (e.g. 0.5) or a larger k gives fewer clusters.'}
                  {merges.length > 0 &&
                    ` Merged so far: ${merges.map((g) => g.join('+')).join(', ')}.`}
                </p>
              </section>
            )}
            {summary && (
              <ClusterBars
                summary={summary}
                selected={clusterSel}
                onSelect={setClusterSel}
                hidden={hidden}
                nEmpty={tiny.length}
                showEmpty={showEmpty}
                onShowEmpty={setShowEmpty}
                names={fullNames}
                unit={Unit}
              />
            )}
            {run.result.flowsom && (
              <FlowSomTree
                som={run.result.flowsom}
                names={cnames}
                selected={clusterSel}
                onSelect={setClusterSel}
              />
            )}
            {ev && (
              <section className="fs-an-section" aria-label="Explained variance">
                <header className="fs-an-sechead">
                  <h3>Explained variance</h3>
                  <span className="fs-an-muted fs-num" data-testid="pca-total">
                    {`PC1–${ev.length} explain ${(100 * evTotal).toFixed(1)}% of variance`}
                  </span>
                </header>
                <ul className="fs-an-bars">
                  {ev.map((v, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: components have a fixed order
                    <li key={i} className="fs-an-barrow-static">
                      <span className="fs-an-barlabel fs-num">PC{i + 1}</span>
                      <span className="fs-an-bartrack">
                        <span
                          className="fs-an-barfill"
                          style={{ width: `${Math.min(100, 100 * v)}%` }}
                        />
                      </span>
                      <span className="fs-an-barvalue fs-num">{`${(100 * v).toFixed(1)}%`}</span>
                    </li>
                  ))}
                </ul>
                <p className="fs-hint">Share of the total variance of all input parameters.</p>
              </section>
            )}
          </div>
        )}
      </div>

      {summary && (
        <Heatmap
          markers={markerLabels}
          summary={summary}
          selected={clusterSel}
          onSelect={setClusterSel}
          hidden={hidden}
          merged={[...mergedAway]}
          names={cnames}
          unit={Unit}
        />
      )}
      {summary && clusterColumn && (
        <Compare
          column={clusterColumn}
          runName={run.step.name}
          unit={kind === 'flowsom' ? 'Metacluster' : 'Cluster'}
          n={summary.n}
          sampleIds={sampleIds}
          selected={clusterSel}
          onSelect={setClusterSel}
          hidden={hidden}
          clusterNames={cnames}
        />
      )}
      {summary && clusterColumn && sampleIds.length > 1 && (
        <Differential
          column={clusterColumn}
          runName={run.step.name}
          stepId={run.step.id}
          unit={Unit}
          n={summary.n}
          sampleIds={sampleIds}
          hidden={hidden}
          exclude={derived}
          inputs={markers}
          selected={clusterSel}
          onSelect={setClusterSel}
        />
      )}
    </section>
  )
}
