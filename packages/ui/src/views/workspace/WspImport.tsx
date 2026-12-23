import { gatesForSample, toEngineGates, useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { AlertTriangle, CheckCircle2, Download, FileUp, Info, XCircle } from 'lucide-react'
import { Fragment, useRef, useState } from 'react'
import { downloadBlob } from '../../export/download'
import { ensureLoaded, importFiles, syncCompensation, useRuntime } from '../../runtime'
import { viewAtom } from '../../shell/atoms'
import {
  checkPair,
  compareCounts,
  type DuplicateMode,
  describeCheck,
  droppedGroups,
  FLOWJO_GROUPS_TAG,
  groupNameOf,
  type ImportPlan,
  identityMismatch,
  matchAll,
  type Pair,
  planImport,
  sortRows,
  type VerifyRow,
  verificationCsv,
} from '../../wsp/convert'
import { sniffFormat } from '../../wsp/sniff'
import type { ImportedWorkspace } from '../../wsp/types'
import '../../wsp/wsp.css'
import { useWsColumns } from './state'
import { WarningList } from './WarningList'
import { shorten, summariseImporter, type WarningItem } from './warnings'
import { wspImportAtom } from './wspState'

/** `reasons` entry of a mapping the user picked. */
const MANUAL = 'manual'

/** A sample in the mapping dropdown: name and event count. */
const optionLabel = (d: { name: string; nEvents: number } | null | undefined) =>
  d ? `${d.name} (${d.nEvents.toLocaleString()} event${d.nEvents === 1 ? '' : 's'})` : ''

/** Engine messages in the words of the person importing. */
export function friendlyError(msg: string): string {
  const det = /detector "(.+?)" is not a column of the frame/.exec(msg)
  if (det) return `The sample has no parameter "${det[1]}", which the compensation matrix needs.`
  const par = /unknown parameter "(.+?)"/.exec(msg)
  if (par) return `The sample has no parameter "${par[1]}", which a gate needs.`
  return msg
}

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
      message: friendlyError(e instanceof Error ? e.message : String(e)),
    })
  }
}

export function WspImportPanel() {
  const [st, setSt] = useAtom(wspImportAtom)
  const doc = useWorkspace((s) => s.doc)
  const engine = useRuntime((s) => s.engine)
  const setView = useSetAtom(viewAtom)
  const [, setColumns] = useWsColumns()
  const drop = useRef<HTMLInputElement>(null)
  const [byResult, setByResult] = useState(false)
  // folded to its summary line, the sample table below gets the height back
  const [folded, setFolded] = useState(false)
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
    const issues = (
      <>
        {st.warnings.length > 0 && (
          <Issues
            title={`${st.warnings.length} warning${st.warnings.length === 1 ? '' : 's'} from the importer`}
            items={st.warnings}
          />
        )}
        {st.notes.length > 0 && (
          <Issues
            title={`${st.notes.length} not imported or approximated`}
            items={st.notes}
            summarise={(l) => l.map((n) => ({ summary: shorten(n), raw: [n] }))}
          />
        )}
        {(st.info?.length ?? 0) > 0 && (
          <Issues
            title="Notes"
            items={st.info ?? []}
            open={false}
            info
            summarise={(l) => l.map((n) => ({ summary: shorten(n), raw: [n] }))}
          />
        )}
      </>
    )
    const actions = (
      <>
        <button type="button" className="fsx-btn" onClick={() => setView('gating')}>
          Open Gating
        </button>
        <button type="button" className="fsx-btn" onClick={close}>
          Close
        </button>
      </>
    )
    if (st.template) {
      const c = st.created
      const nGates = c?.gates.length ?? 0
      const groups = [...new Set(c?.gates.map((g) => g.groupName) ?? [])]
      const sampleNames = new Map(docSamples.map((d) => [d.id, d.name]))
      return (
        <section className="fsx-wsp" aria-label="Gating-ML import summary">
          <header className="fsx-wsp-head">
            <h3>Applied {st.fileName}</h3>
            <span className="fsx-spacer" />
            {actions}
          </header>
          <p className="fsx-wsp-summary" data-testid="wsp-summary">
            <span className="fsx-chip fsx-chip-ok">
              {nGates} gate{nGates === 1 ? '' : 's'} created
            </span>{' '}
            {groups.length > 0 && (
              <span className="fsx-chip">
                in {groups.length === 1 ? 'group' : 'groups'} {groups.join(', ')}
              </span>
            )}{' '}
            {(c?.transforms.length ?? 0) > 0 && (
              <span className="fsx-chip">{c?.transforms.length} sample scales set</span>
            )}{' '}
            {count('skipped') > 0 && (
              <span className="fsx-chip fsx-chip-warn">{count('skipped')} not evaluated</span>
            )}
          </p>
          {issues}
          <div className="fsx-wsp-table-wrap">
            {c && (c.transforms.length > 0 || c.compensations.length > 0) && (
              <ul className="fsx-wsp-created" aria-label="Created settings">
                {c.compensations.map((n) => (
                  <li key={n}>Compensation matrix “{n}” added and assigned</li>
                ))}
                {c.transforms.map((t) => (
                  <li key={`${t.sampleId}|${t.param}`}>
                    {sampleNames.get(t.sampleId) ?? t.sampleId}: {t.param} shown on a {t.spec.type}{' '}
                    scale
                  </li>
                ))}
              </ul>
            )}
            <table className="fsx-ws-table" aria-label="Created populations">
              <thead>
                <tr>
                  <th>Sample</th>
                  <th>Population</th>
                  <th className="fsx-r">Events</th>
                </tr>
              </thead>
              <tbody>
                {st.rows.map((r) => (
                  <tr key={`${r.sampleName}|${r.population}`}>
                    <td>{r.sampleName}</td>
                    <td>{r.population}</td>
                    <td className="fsx-r fs-num">
                      {r.status === 'skipped'
                        ? `not evaluated (${r.note})`
                        : (r.flowstate?.toLocaleString() ?? '–')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )
    }
    const sorted = sortRows(st.rows, byResult)
    return (
      <section
        className="fsx-wsp"
        aria-label="FlowJo import verification"
        data-folded={folded || undefined}
      >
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
          <button
            type="button"
            className="fsx-btn"
            aria-expanded={!folded}
            data-testid="wsp-fold"
            onClick={() => setFolded((f) => !f)}
          >
            {folded ? 'Show details' : 'Hide details'}
          </button>
          {!folded && (
            <select
              className="fsx-select"
              aria-label="Sort verification"
              // its options say what it does; a tip would only cover the result chips below
              data-no-tip
              value={byResult ? 'result' : 'sample'}
              onChange={(e) => setByResult(e.target.value === 'result')}
            >
              <option value="sample">By sample and hierarchy</option>
              <option value="result">Differences first</option>
            </select>
          )}
          {actions}
        </header>
        <p className="fsx-wsp-summary" data-testid="wsp-summary">
          <span className="fsx-chip fsx-chip-ok">{count('exact')} exact</span>{' '}
          {count('within') > 0 && (
            <>
              <span
                className="fsx-chip fsx-chip-warn"
                title="Counts that differ from FlowJo by a few events (at most 0.01%)"
              >
                {count('within')} differ slightly
              </span>{' '}
            </>
          )}
          <span className={`fsx-chip ${count('fail') ? 'fsx-chip-bad' : ''}`}>
            {count('fail')} differ
          </span>{' '}
          <span className="fsx-chip">{count('unknown')} without a FlowJo count</span>
          {count('skipped') > 0 && (
            <>
              {' '}
              <span className="fsx-chip fsx-chip-warn">{count('skipped')} not evaluated</span>
            </>
          )}
        </p>
        {!folded && issues}
        <div className="fsx-wsp-table-wrap" hidden={folded}>
          <table className="fsx-ws-table fsx-wsp-verify" aria-label="Verification">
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
                  <td title={r.sampleName}>{r.sampleName}</td>
                  <td>
                    {/* long paths wrap after a slash, never inside a gate name */}
                    {r.population.split('/').map((part, k) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: path segments are positional
                      <Fragment key={k}>
                        {k > 0 && (
                          <>
                            /<wbr />
                          </>
                        )}
                        {part}
                      </Fragment>
                    ))}
                  </td>
                  <td className="fsx-r fs-num">{r.flowjo?.toLocaleString() ?? '–'}</td>
                  <td className="fsx-r fs-num">{r.flowstate?.toLocaleString() ?? '–'}</td>
                  <td className="fsx-r fs-num">{r.diff === null ? '–' : signed(r.diff)}</td>
                  <td className="fsx-r fs-num">{r.pct === null ? '–' : signed(r.pct, 3)}</td>
                  <td>
                    <StatusChip status={r.status} note={r.note} diff={r.diff} />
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
  const skipMissing = st.skipMissing ?? []
  const dupMode: DuplicateMode = st.duplicates ?? 'skip'
  const pairs: Pair[] = isTemplate
    ? st.applyTo.flatMap((id) =>
        imp.samples[0] ? [{ imported: imp.samples[0], docSampleId: id }] : [],
      )
    : imp.samples.flatMap((s, i) => {
        const id = st.mapping[i]
        return id ? [{ imported: s, docSampleId: id }] : []
      })
  const problems = new Map(
    pairs.flatMap((p) => {
      const text = describeCheck(checkPair(p, doc.samples[p.docSampleId]))
      return text ? [[p.docSampleId, text] as const] : []
    }),
  )
  const unresolved = [...problems.keys()].filter((id) => !skipMissing.includes(id))
  // workspace samples (rows), not FCS files: several rows can map to one file
  const unresolvedRows = pairs.filter((p) => unresolved.includes(p.docSampleId)).length
  let previewId = 0
  const preview = planImport(imp, pairs, doc, () => `preview-${previewId++}`, {
    duplicates: 'skip',
  })
  const dupGroups = [...new Set(preview.duplicates.map((d) => d.groupName))]
  const confirmed = st.confirmed ?? []
  const mismatch = isTemplate
    ? []
    : imp.samples.map((s, i) => {
        const id = st.mapping[i]
        return id ? identityMismatch({ imported: s, docSampleId: id }, doc.samples[id]) : []
      })
  const confirmKey = (i: number) => `${i}:${st.mapping[i] ?? ''}`
  const unconfirmed = mismatch.filter((m, i) => m.length > 0 && !confirmed.includes(confirmKey(i)))
  const importable = preview.created.gates.length + preview.duplicates.length
  // (a FlowJo workspace still brings its scales, matrix and the total count to check)
  const nothing =
    mappedCount === 0 || importable > 0 || !(nGates === 0 || isTemplate)
      ? null
      : nGates === 0
        ? 'Nothing to import: no gate in this file can be created here (see the warnings).'
        : 'Nothing to import: every gate needs a parameter the chosen samples lack.'
  const multi = isTemplate
    ? []
    : imp.samples.filter((s, i) => st.mapping[i] && droppedGroups(s).length > 0)
  const canImport =
    mappedCount > 0 && !!engine && unresolved.length === 0 && unconfirmed.length === 0 && !nothing
  const setSkip = (id: string, on: boolean) =>
    setSt({
      ...st,
      skipMissing: on ? [...skipMissing, id] : skipMissing.filter((x) => x !== id),
    })
  const problemFor = (id: string | null) => {
    const text = id ? problems.get(id) : undefined
    if (!id || !text) return null
    return (
      <span className="fsx-wsp-problem">
        <span className="fsx-chip fsx-chip-bad" data-testid="wsp-missing">
          {text}
        </span>{' '}
        <label className="fsx-wsp-skip">
          <input
            type="checkbox"
            checked={skipMissing.includes(id)}
            onChange={(e) => setSkip(id, e.target.checked)}
          />{' '}
          Import anyway, skipping those gates
        </label>
      </span>
    )
  }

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
    const reasons = [...st.reasons]
    const mapping = st.mapping.map((m, i) => {
      if (m) return m
      const hit = matches[k++]
      reasons[i] = hit?.reason ?? null
      return hit?.docSampleId ?? null
    })
    setSt({ ...st, mapping, reasons, applyTo: isTemplate ? list.map((s) => s.id) : st.applyTo })
  }

  const confirm = async () => {
    if (!engine || !canImport) return
    setSt({ stage: 'running', fileName: st.fileName })
    const key = `wsp-import-${Date.now()}`
    let dispatched = false
    try {
      const ws = useWorkspace.getState()
      const plan: ImportPlan = planImport(imp, pairs, ws.doc, undefined, { duplicates: dupMode })
      const label = isTemplate ? 'Import Gating-ML' : 'Import FlowJo workspace'
      for (const c of plan.commands) {
        useWorkspace.getState().dispatch(c, key, dispatched ? undefined : { label })
        dispatched = true
      }
      // samples in several FlowJo groups: their groups show in a tag column at once
      const after = useWorkspace.getState().doc
      if (pairs.some((p) => after.samples[p.docSampleId]?.tags[FLOWJO_GROUPS_TAG])) {
        const col = `tag:${FLOWJO_GROUPS_TAG}`
        // part of the import's undo step
        setColumns((cols) => (cols.includes(col) ? cols : [...cols, col]), key)
      }
      const rows: VerifyRow[] = []
      for (const t of plan.verify) {
        await ensureLoaded(t.docSampleId)
        await syncCompensation(t.docSampleId)
        const eid = useRuntime.getState().engineIds[t.docSampleId]
        if (!eid) continue
        const gates = toEngineGates(gatesForSample(useWorkspace.getState().doc, t.docSampleId))
        const ev = await engine.evaluate(eid, gates)
        if (t.expectedTotal !== null || isTemplate) {
          rows.push({
            sampleName: t.sampleName,
            population: '(all events)',
            flowjo: t.expectedTotal,
            flowstate: ev.total,
            ...compareCounts(t.expectedTotal, ev.total),
          })
        }
        for (const p of t.populations) {
          if (p.gateId === null) {
            rows.push({
              sampleName: t.sampleName,
              population: p.path,
              flowjo: p.expected,
              flowstate: null,
              diff: null,
              pct: null,
              status: 'skipped',
              note: p.skipped ?? 'not imported',
            })
            continue
          }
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
        info: plan.info,
        warnings: imp.warnings,
        template: isTemplate,
        created: plan.created,
      })
    } catch (e) {
      // never leave a half-imported tree behind
      const w = useWorkspace.getState()
      if (dispatched && w.history.past.at(-1)?.coalesce === key) w.undo()
      setSt({
        stage: 'error',
        fileName: st.fileName,
        message: `Nothing was imported. ${friendlyError(e instanceof Error ? e.message : String(e))}`,
      })
    }
  }

  return (
    <section className="fsx-wsp" aria-label="FlowJo import review">
      <header className="fsx-wsp-head">
        <h3>
          {isTemplate
            ? `Gating-ML file “${st.fileName}”`
            : `FlowJo workspace “${imp.workspace_name || st.fileName}”`}
        </h3>
        <span className="fsx-muted">
          {imp.flowjo_version ? `FlowJo ${imp.flowjo_version} · ` : ''}
          {isTemplate
            ? `${nGates} gate${nGates === 1 ? '' : 's'}`
            : `${imp.samples.length} sample${imp.samples.length === 1 ? '' : 's'}${
                imp.groups.length > 0
                  ? ` · ${imp.groups.length} group${imp.groups.length === 1 ? '' : 's'}`
                  : ''
              } · up to ${nGates} gate${nGates === 1 ? '' : 's'}`}
        </span>
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={!canImport}
          title={
            nothing ??
            (unresolved.length > 0
              ? 'Some samples lack parameters the gates need: choose to skip those gates first'
              : unconfirmed.length > 0
                ? 'Some FCS files may not be the files of the workspace: confirm each one first'
                : undefined)
          }
          onClick={() => void confirm()}
        >
          Import into {mappedCount} sample{mappedCount === 1 ? '' : 's'}
        </button>
      </header>

      {imp.warnings.length > 0 && (
        <Issues
          title={`${imp.warnings.length} warning${imp.warnings.length === 1 ? '' : 's'} from the importer`}
          items={imp.warnings}
          // a long list folds away so the mapping below stays in view (the count shows)
          open={imp.warnings.length <= 2}
        />
      )}

      {nothing && (
        <p className="fsx-error" role="alert" data-testid="wsp-nothing">
          {nothing}
        </p>
      )}

      {unresolvedRows > 0 && (
        <p className="fsx-error" role="alert" data-testid="wsp-blocked">
          {unresolvedRows} sample{unresolvedRows === 1 ? ' lacks' : 's lack'} parameters these gates
          need. Map {unresolvedRows === 1 ? 'it' : 'them'} to the right FCS file, or import anyway
          and skip the gates that cannot be evaluated.
        </p>
      )}

      {unconfirmed.length > 0 && (
        <p className="fsx-error" role="alert" data-testid="wsp-identity">
          {unconfirmed.length} FCS file{unconfirmed.length === 1 ? ' does' : 's do'} not match the
          workspace sample {unconfirmed.length === 1 ? 'it is' : 'they are'} mapped to (event count,
          file name, date or start time). FlowJo's gates and counts belong to the original file:
          choose the right file, or confirm each one to import anyway.
        </p>
      )}

      {multi.length > 0 && (
        <p className="fsx-wsp-note" data-testid="wsp-groups-note">
          {multi.length} sample{multi.length === 1 ? ' is' : 's are'} in more than one FlowJo group.
          A sample is in one group in FlowState: each goes to the group that owns its gates (shown
          first), and all its FlowJo groups are kept in the tag “{FLOWJO_GROUPS_TAG}”.
        </p>
      )}

      {preview.duplicates.length > 0 && (
        <fieldset className="fsx-wsp-dup" data-testid="wsp-duplicates">
          <legend>
            {preview.duplicates.length} population
            {preview.duplicates.length === 1 ? '' : 's'} already exist in{' '}
            {dupGroups.length === 1 ? 'group' : 'groups'} {dupGroups.join(', ')} (same name and
            parent)
          </legend>
          {(
            [
              ['replace', 'Replace', 'remove the existing gates (and their sub-populations) first'],
              ['keep', 'Keep both', 'add the imported gates with a numbered name'],
              ['skip', 'Skip', 'keep the existing gates; add only what is new'],
            ] as const
          ).map(([v, label, hint]) => (
            <label key={v}>
              <input
                type="radio"
                name="wsp-dup"
                value={v}
                checked={dupMode === v}
                onChange={() => setSt({ ...st, duplicates: v })}
              />{' '}
              {label} <span className="fsx-muted">— {hint}</span>
            </label>
          ))}
        </fieldset>
      )}

      {isTemplate ? (
        <div className="fsx-wsp-table-wrap">
          <p className="fsx-muted">
            A Gating-ML file holds a gate template. Choose the samples it applies to; the gates are
            added to each sample's current group.
          </p>
          {docSamples.length === 0 && (
            <p role="status">
              There are no samples yet. Cancel, import the FCS files first, then import this file
              again.
            </p>
          )}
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
                </label>{' '}
                {st.applyTo.includes(s.id) && problemFor(s.id)}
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
                    <GroupsCell s={s} />
                  </td>
                  <td className="fsx-r fs-num">{s.gates.length}</td>
                  <td className="fsx-r fs-num">{s.expected_total?.toLocaleString() ?? '–'}</td>
                  <td>
                    <select
                      className="fsx-select fsx-wsp-map"
                      aria-label={`FCS file for ${s.name}`}
                      title={optionLabel(st.mapping[i] ? doc.samples[st.mapping[i] ?? ''] : null)}
                      value={st.mapping[i] ?? ''}
                      onChange={(e) => {
                        const mapping = [...st.mapping]
                        const reasons = [...st.reasons]
                        mapping[i] = e.target.value || null
                        // the user's pick, whatever the automatic match was
                        reasons[i] = e.target.value ? MANUAL : null
                        setSt({ ...st, mapping, reasons })
                      }}
                    >
                      <option value="">Not imported (FCS file missing)</option>
                      {docSamples.map((d) => (
                        <option key={d.id} value={d.id}>
                          {optionLabel(d)}
                        </option>
                      ))}
                    </select>{' '}
                    {st.reasons[i] === MANUAL && st.mapping[i] && (
                      <span className="fsx-chip" data-testid="wsp-reason">
                        chosen manually
                      </span>
                    )}
                    {st.reasons[i] && st.reasons[i] !== MANUAL && st.mapping[i] && (
                      <span className="fsx-chip fsx-chip-accent" data-testid="wsp-reason">
                        matched by {st.reasons[i]}
                      </span>
                    )}
                    {!st.mapping[i] && (
                      <span className="fsx-chip fsx-chip-warn">needs FCS file</span>
                    )}{' '}
                    {problemFor(st.mapping[i] ?? null)}
                    {(mismatch[i]?.length ?? 0) > 0 && (
                      <span className="fsx-wsp-problem" data-testid="wsp-mismatch">
                        <span className="fsx-chip fsx-chip-bad">
                          different file? {mismatch[i]?.join('; ')}
                        </span>{' '}
                        <label className="fsx-wsp-skip">
                          <input
                            type="checkbox"
                            checked={confirmed.includes(confirmKey(i))}
                            onChange={(e) =>
                              setSt({
                                ...st,
                                confirmed: e.target.checked
                                  ? [...confirmed, confirmKey(i)]
                                  : confirmed.filter((x) => x !== confirmKey(i)),
                              })
                            }
                          />{' '}
                          Use this file anyway
                        </label>
                      </span>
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

/** "+1,234" / "-0.012": thousands separators, explicit sign. */
export const signed = (v: number, digits = 0) =>
  `${v > 0 ? '+' : ''}${v.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`

function StatusChip({
  status,
  note,
  diff,
}: {
  status: VerifyRow['status']
  note?: string | undefined
  diff?: number | null
}) {
  if (status === 'skipped')
    return <span className="fsx-chip fsx-chip-warn">not evaluated ({note})</span>
  if (status === 'exact')
    return (
      <span className="fsx-chip fsx-chip-ok">
        <CheckCircle2 size={12} /> exact
      </span>
    )
  if (status === 'within')
    return (
      <span
        className="fsx-chip fsx-chip-warn"
        title="A difference of at most 0.01% of FlowJo's count, often events on a gate edge"
      >
        <AlertTriangle size={12} /> differs by {Math.abs(diff ?? 0).toLocaleString()} event
        {Math.abs(diff ?? 0) === 1 ? '' : 's'}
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

/** FlowJo groups of a sample: the one it goes to first, those it leaves struck through. */
function GroupsCell({ s }: { s: ImportedWorkspace['samples'][number] }) {
  if (s.groups.length === 0) return <>–</>
  const kept = groupNameOf(s)
  const lost = new Set(droppedGroups(s))
  const order = [...s.groups].sort((a, b) => Number(b === kept) - Number(a === kept))
  return (
    <>
      {order.map((g, k) => (
        <span key={g}>
          {k > 0 && ', '}
          {lost.has(g) ? (
            <s title="Not kept as a group: a sample is in one group in FlowState (kept in the tag)">
              {g}
            </s>
          ) : (
            <strong>{g}</strong>
          )}
        </span>
      ))}
    </>
  )
}

function Issues({
  title,
  items,
  open = true,
  info = false,
  summarise = summariseImporter,
}: {
  title: string
  items: string[]
  open?: boolean
  /** Plain notes, not problems: no warning sign. */
  info?: boolean
  summarise?: (items: string[]) => WarningItem[]
}) {
  return (
    <details className="fsx-wsp-issues" open={open} data-kind={info ? 'info' : undefined}>
      <summary>
        {info ? <Info size={14} /> : <AlertTriangle size={14} />} {title}
      </summary>
      <WarningList items={summarise(items)} />
    </details>
  )
}
