import { gatesForSample, toEngineGates, useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { AlertTriangle, CheckCircle2, Download, FileUp, XCircle } from 'lucide-react'
import { useRef } from 'react'
import { downloadBlob } from '../../export/download'
import { ensureLoaded, importFiles, syncCompensation, useRuntime } from '../../runtime'
import { viewAtom } from '../../shell/atoms'
import {
  compareCounts,
  matchAll,
  type Pair,
  planImport,
  type VerifyRow,
  verificationCsv,
} from '../../wsp/convert'
import { sniffFormat } from '../../wsp/sniff'
import type { ImportedWorkspace } from '../../wsp/types'
import { wspImportAtom } from './wspState'

/** Read a .wsp / Gating-ML file, ask the engine to parse it and open the inline review panel. */
export async function openWorkspaceFile(
  file: File,
  engine: NonNullable<ReturnType<typeof useRuntime.getState>['engine']>,
  set: (v: import('./wspState').WspStage | null) => void,
) {
  set({ stage: 'running', fileName: file.name })
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const kind = sniffFormat(new TextDecoder().decode(bytes.slice(0, 8000)))
    const parsed = (kind === 'gatingml'
      ? await engine.parseGatingMl(bytes)
      : await engine.parseWsp(bytes)) as unknown as ImportedWorkspace
    const doc = useWorkspace.getState().doc
    const docSamples = doc.sampleOrder.flatMap((id) => (doc.samples[id] ? [doc.samples[id]] : []))
    const matches = matchAll(parsed, docSamples)
    set({
      stage: 'review',
      fileName: file.name,
      imp: parsed,
      mapping: matches.map((m) => m?.docSampleId ?? null),
      reasons: matches.map((m) => m?.reason ?? null),
      applyTo: kind === 'gatingml' ? docSamples.map((d) => d.id) : [],
    })
  } catch (e) {
    set({
      stage: 'error',
      fileName: file.name,
      message: e instanceof Error ? e.message : String(e),
    })
  }
}

export function WspImportPanel() {
  const [st, setSt] = useAtom(wspImportAtom)
  const doc = useWorkspace((s) => s.doc)
  const engine = useRuntime((s) => s.engine)
  const setView = useSetAtom(viewAtom)
  const drop = useRef<HTMLInputElement>(null)
  if (!st) return null
  const close = () => setSt(null)

  if (st.stage === 'running') {
    return (
      <section className="fsx-wsp" aria-label="FlowJo import" aria-busy="true">
        <p className="fsx-muted">Reading {st.fileName}…</p>
      </section>
    )
  }
  if (st.stage === 'error') {
    return (
      <section className="fsx-wsp" aria-label="FlowJo import">
        <header className="fsx-wsp-head">
          <h3>Could not import {st.fileName}</h3>
          <button type="button" className="fsx-btn" onClick={close}>
            Close
          </button>
        </header>
        <p className="fsx-error" role="alert">
          {st.message}
        </p>
      </section>
    )
  }

  const docSamples = doc.sampleOrder.flatMap((id) => (doc.samples[id] ? [doc.samples[id]] : []))

  if (st.stage === 'done') {
    const count = (s: VerifyRow['status']) => st.rows.filter((r) => r.status === s).length
    const sorted = [...st.rows].sort(
      (a, b) => rank(a.status) - rank(b.status) || a.sampleName.localeCompare(b.sampleName),
    )
    return (
      <section className="fsx-wsp" aria-label="FlowJo import verification">
        <header className="fsx-wsp-head">
          <h3>Imported {st.fileName}: verification against FlowJo counts</h3>
          <span className="fsx-spacer" />
          <button
            type="button"
            className="fsx-btn"
            onClick={() =>
              downloadBlob(
                'flowjo-verification.csv',
                new Blob([verificationCsv(st.rows)], { type: 'text/csv;charset=utf-8' }),
              )
            }
          >
            <Download size={14} /> Export verification CSV
          </button>
          <button type="button" className="fsx-btn" onClick={() => setView('gating')}>
            Open Gating
          </button>
          <button type="button" className="fsx-btn" onClick={close}>
            Close
          </button>
        </header>
        <p className="fsx-wsp-summary" data-testid="wsp-summary">
          <span className="fsx-chip fsx-chip-ok">{count('exact')} exact</span>{' '}
          <span className="fsx-chip fsx-chip-ok">{count('within')} within 0.01%</span>{' '}
          <span className={`fsx-chip ${count('fail') ? 'fsx-chip-bad' : ''}`}>
            {count('fail')} differ
          </span>{' '}
          <span className="fsx-chip">{count('unknown')} without a FlowJo count</span>
        </p>
        {st.warnings.length + st.notes.length > 0 && (
          <Issues title="Not imported or approximated" items={[...st.notes, ...st.warnings]} />
        )}
        <div className="fsx-wsp-table-wrap">
          <table className="fsx-ws-table" aria-label="Verification">
            <thead>
              <tr>
                <th>Sample</th>
                <th>Population</th>
                <th className="fsx-r">FlowJo</th>
                <th className="fsx-r">FlowState</th>
                <th className="fsx-r">Diff</th>
                <th className="fsx-r">% diff</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={`${r.sampleName}|${r.population}`}>
                  <td>{r.sampleName}</td>
                  <td>{r.population}</td>
                  <td className="fsx-r fs-num">{r.flowjo?.toLocaleString() ?? '–'}</td>
                  <td className="fsx-r fs-num">{r.flowstate.toLocaleString()}</td>
                  <td className="fsx-r fs-num">{r.diff ?? '–'}</td>
                  <td className="fsx-r fs-num">{r.pct === null ? '–' : r.pct.toFixed(3)}</td>
                  <td>
                    <StatusChip status={r.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    )
  }

  const { imp } = st
  const isTemplate = imp.format === 'gating-ml'
  const nGates = imp.samples.reduce((n, s) => Math.max(n, s.gates.length), 0)
  const mappedCount = isTemplate ? st.applyTo.length : st.mapping.filter(Boolean).length

  const rematch = () => {
    const matches = matchAll(imp, docSamples)
    setSt({
      ...st,
      mapping: matches.map((m, i) => st.mapping[i] ?? m?.docSampleId ?? null),
      reasons: matches.map((m, i) =>
        st.mapping[i] ? (st.reasons[i] ?? null) : (m?.reason ?? null),
      ),
    })
  }

  const addFiles = async (files: File[]) => {
    await importFiles(files)
    // read the fresh document, not the render-time snapshot
    const d = useWorkspace.getState().doc
    const list = d.sampleOrder.flatMap((id) => (d.samples[id] ? [d.samples[id]] : []))
    const used = new Set(st.mapping.filter((x): x is string => !!x))
    const matches = matchAll(
      { ...imp, samples: imp.samples.filter((_, i) => !st.mapping[i]) },
      list.filter((s) => !used.has(s.id)),
    )
    let k = 0
    const mapping = st.mapping.map((m) => (m ? m : (matches[k++]?.docSampleId ?? null)))
    setSt({ ...st, mapping, applyTo: isTemplate ? list.map((s) => s.id) : st.applyTo })
  }

  const confirm = async () => {
    if (!engine) return
    const pairs: Pair[] = isTemplate
      ? st.applyTo.flatMap((id) =>
          imp.samples[0] ? [{ imported: imp.samples[0], docSampleId: id }] : [],
        )
      : imp.samples.flatMap((s, i) => {
          const id = st.mapping[i]
          return id ? [{ imported: s, docSampleId: id }] : []
        })
    setSt({ stage: 'running', fileName: st.fileName })
    try {
      const ws = useWorkspace.getState()
      const plan = planImport(imp, pairs, ws.doc)
      const key = `wsp-import-${Date.now()}`
      for (const c of plan.commands) useWorkspace.getState().dispatch(c, key)
      const rows: VerifyRow[] = []
      for (const t of plan.verify) {
        await ensureLoaded(t.docSampleId)
        await syncCompensation(t.docSampleId)
        const eid = useRuntime.getState().engineIds[t.docSampleId]
        if (!eid) continue
        const gates = toEngineGates(gatesForSample(useWorkspace.getState().doc, t.docSampleId))
        const ev = await engine.evaluate(eid, gates)
        if (t.expectedTotal !== null) {
          rows.push({
            sampleName: t.sampleName,
            population: '(all events)',
            flowjo: t.expectedTotal,
            flowstate: ev.total,
            ...compareCounts(t.expectedTotal, ev.total),
          })
        }
        for (const p of t.populations) {
          const fs = ev.counts[p.gateId] ?? 0
          rows.push({
            sampleName: t.sampleName,
            population: p.path,
            flowjo: p.expected,
            flowstate: fs,
            ...compareCounts(p.expected, fs),
          })
        }
      }
      setSt({
        stage: 'done',
        fileName: st.fileName,
        rows,
        notes: plan.notes,
        warnings: imp.warnings,
      })
    } catch (e) {
      setSt({
        stage: 'error',
        fileName: st.fileName,
        message: e instanceof Error ? e.message : String(e),
      })
    }
  }

  return (
    <section className="fsx-wsp" aria-label="FlowJo import review">
      <header className="fsx-wsp-head">
        <h3>
          {isTemplate ? 'Gating-ML' : 'FlowJo workspace'} “{imp.workspace_name || st.fileName}”
        </h3>
        <span className="fsx-muted">
          {imp.flowjo_version ? `FlowJo ${imp.flowjo_version} · ` : ''}
          {imp.samples.length} sample{imp.samples.length === 1 ? '' : 's'}
          {imp.groups.length > 0 ? ` · ${imp.groups.length} groups` : ''} · up to {nGates} gates
        </span>
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={mappedCount === 0 || !engine}
          onClick={() => void confirm()}
        >
          Import into {mappedCount} sample{mappedCount === 1 ? '' : 's'}
        </button>
      </header>

      {imp.warnings.length > 0 && (
        <Issues
          title={`${imp.warnings.length} warning${imp.warnings.length === 1 ? '' : 's'} from the importer`}
          items={imp.warnings}
        />
      )}

      {isTemplate ? (
        <div className="fsx-wsp-table-wrap">
          <p className="fsx-muted">
            A Gating-ML file holds a gate template. Choose the samples it applies to.
          </p>
          <ul className="fsx-wsp-list">
            {docSamples.map((s) => (
              <li key={s.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={st.applyTo.includes(s.id)}
                    onChange={(e) =>
                      setSt({
                        ...st,
                        applyTo: e.target.checked
                          ? [...st.applyTo, s.id]
                          : st.applyTo.filter((x) => x !== s.id),
                      })
                    }
                  />{' '}
                  {s.name}
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="fsx-wsp-table-wrap">
          <table className="fsx-ws-table" aria-label="Sample mapping">
            <thead>
              <tr>
                <th>Workspace sample</th>
                <th>Groups</th>
                <th className="fsx-r">Gates</th>
                <th className="fsx-r">Events</th>
                <th>Matched FCS file</th>
              </tr>
            </thead>
            <tbody>
              {imp.samples.map((s, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: sample ids can repeat across a workspace
                <tr key={`${s.sample_id}-${i}`}>
                  <td>{s.name}</td>
                  <td className="fsx-muted">
                    {s.groups.filter((g) => !/^all samples$/i.test(g)).join(', ') || '–'}
                  </td>
                  <td className="fsx-r fs-num">{s.gates.length}</td>
                  <td className="fsx-r fs-num">{s.expected_total?.toLocaleString() ?? '–'}</td>
                  <td>
                    <select
                      className="fsx-select"
                      aria-label={`FCS file for ${s.name}`}
                      value={st.mapping[i] ?? ''}
                      onChange={(e) => {
                        const mapping = [...st.mapping]
                        mapping[i] = e.target.value || null
                        setSt({ ...st, mapping })
                      }}
                    >
                      <option value="">Not imported (FCS file missing)</option>
                      {docSamples.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.nEvents.toLocaleString()} events)
                        </option>
                      ))}
                    </select>{' '}
                    {st.reasons[i] && st.mapping[i] && (
                      <span className="fsx-chip fsx-chip-accent">matched by {st.reasons[i]}</span>
                    )}
                    {!st.mapping[i] && (
                      <span className="fsx-chip fsx-chip-warn">needs FCS file</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="fsx-toolbar">
            <button type="button" className="fsx-btn" onClick={() => drop.current?.click()}>
              <FileUp size={14} /> Add the FCS files this workspace refers to…
            </button>
            <input
              ref={drop}
              type="file"
              accept=".fcs,.lmd"
              multiple
              hidden
              data-testid="wsp-fcs-input"
              onChange={(e) => {
                void addFiles(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
            <button type="button" className="fsx-btn fsx-btn-ghost" onClick={rematch}>
              Re-match automatically
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

const rank = (s: VerifyRow['status']) => ({ fail: 0, unknown: 1, within: 2, exact: 3 })[s]

function StatusChip({ status }: { status: VerifyRow['status'] }) {
  if (status === 'exact')
    return (
      <span className="fsx-chip fsx-chip-ok">
        <CheckCircle2 size={12} /> exact
      </span>
    )
  if (status === 'within')
    return (
      <span className="fsx-chip fsx-chip-ok">
        <CheckCircle2 size={12} /> within 0.01%
      </span>
    )
  if (status === 'fail')
    return (
      <span className="fsx-chip fsx-chip-bad">
        <XCircle size={12} /> differs
      </span>
    )
  return <span className="fsx-chip">no FlowJo count</span>
}

function Issues({ title, items }: { title: string; items: string[] }) {
  return (
    <details className="fsx-wsp-issues" open={items.length <= 6}>
      <summary>
        <AlertTriangle size={14} /> {title}
      </summary>
      <ul>
        {items.map((w, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: warnings can repeat verbatim
          <li key={i}>{w}</li>
        ))}
      </ul>
    </details>
  )
}
