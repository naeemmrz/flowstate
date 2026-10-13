import { newId, type SampleDoc, useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { Copy, Download, FilePlus2, FileUp, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { downloadBytes, pickFiles, safeFileName } from '../../project'
import '../../project/ui.css'
import { selectedSampleAtom } from '../../shell/atoms'
import './compensation.css'
import { ControlsPanel } from './ControlsPanel'
import { MatrixEditor } from './MatrixEditor'
import { PairPlot } from './PairPlot'
import { canApply, detectorNames, identity, parseMatrixText, serializeMatrixCsv } from './spillover'
import { compCellAtom, compTabAtom, selectedCompAtom } from './state'
import { TransformsPanel } from './TransformsPanel'

const originLabel = {
  acquisition: 'acquisition',
  manual: 'manual',
  controls: 'from controls',
  import: 'imported',
} as const

export function CompensationView() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [tab, setTab] = useAtom(compTabAtom)
  const [selectedComp, setSelectedComp] = useAtom(selectedCompAtom)
  const selectedSample = useAtomValue(selectedSampleAtom)
  const cell = useAtomValue(compCellAtom)
  const [showControls, setShowControls] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [notice, setNotice] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)

  const sample: SampleDoc | undefined =
    (selectedSample ? doc.samples[selectedSample] : undefined) ?? Object.values(doc.samples)[0]
  const comp = selectedComp ? doc.compensations[selectedComp] : undefined

  useEffect(() => {
    if (selectedComp && !doc.compensations[selectedComp]) {
      setSelectedComp(null)
      return
    }
    if (!selectedComp) {
      const own = sample?.compensationId && doc.compensations[sample.compensationId]
      const first = own ? own.id : doc.compensationOrder[0]
      if (first) setSelectedComp(first)
    }
  }, [doc.compensations, doc.compensationOrder, sample, selectedComp, setSelectedComp])

  const add = (
    name: string,
    spec: ReturnType<typeof identity>,
    origin: 'manual' | 'import' | 'acquisition',
  ) => {
    const id = newId()
    dispatch({ type: 'addCompensation', comp: { id, name, spec, origin } })
    setSelectedComp(id)
    return id
  }

  const importText = (text: string, name: string) => {
    const r = parseMatrixText(text)
    if (!r.ok) return setNotice({ kind: 'bad', text: `Could not read matrix: ${r.error}` })
    add(name, r.spec, 'import')
    setNotice({
      kind: 'ok',
      text: `Imported ${r.spec.detectors.length}×${r.spec.detectors.length} matrix`,
    })
  }

  const assign = (ids: string[]) => {
    if (!comp) return
    const ok = ids.filter(
      (id) => doc.samples[id] && canApply(comp.spec, doc.samples[id]?.params ?? []),
    )
    dispatch({ type: 'assignCompensation', sampleIds: ok, compensationId: comp.id })
    const skipped = ids.length - ok.length
    setNotice({
      kind: skipped ? 'bad' : 'ok',
      text: `Applied to ${ok.length} sample${ok.length === 1 ? '' : 's'}${skipped ? `; ${skipped} skipped because they lack some detectors` : ''}`,
    })
  }
  const groupIds = sample
    ? Object.values(doc.samples)
        .filter((s) => s.groupId === sample.groupId)
        .map((s) => s.id)
    : []

  const pair = (() => {
    if (!comp || comp.spec.detectors.length < 2) return null
    const n = comp.spec.detectors.length
    const row = cell?.row ?? 0
    let col = cell?.col ?? 1
    if (col === row) col = (row + 1) % n
    return { x: comp.spec.detectors[row] as string, y: comp.spec.detectors[col] as string }
  })()
  const acquisition = sample?.spillover ?? null

  return (
    <div className="fsx-comp">
      <nav className="fsx-comp-list" aria-label="Compensation matrices">
        <div className="fsx-toolbar">
          <strong>Matrices</strong>
          <span className="fsx-spacer" />
          <button
            type="button"
            className="fsx-btn fsx-btn-ghost"
            aria-label="New blank matrix from this sample's detectors"
            disabled={!sample}
            onClick={() =>
              sample && add('Untitled matrix', identity(detectorNames(sample.params)), 'manual')
            }
          >
            <FilePlus2 size={14} />
          </button>
          <button
            type="button"
            className="fsx-btn fsx-btn-ghost"
            aria-label="Import matrix from CSV"
            onClick={async () => {
              const f = (await pickFiles('.csv,.tsv,.txt,.mtx', false))[0]
              if (f) importText(await f.text(), f.name.replace(/\.[^.]+$/, ''))
            }}
          >
            <FileUp size={14} />
          </button>
        </div>
        <div role="listbox" aria-label="Compensation matrices">
          {doc.compensationOrder.map((id) => {
            const c = doc.compensations[id]
            if (!c) return null
            const users = Object.values(doc.samples).filter((s) => s.compensationId === id).length
            return (
              <div
                key={id}
                role="option"
                tabIndex={0}
                className="fsx-comp-item"
                aria-selected={selectedComp === id}
                onClick={() => setSelectedComp(id)}
                onKeyDown={(e) => e.key === 'Enter' && setSelectedComp(id)}
              >
                <span className="fsx-comp-item-name" title={c.name}>
                  {c.name}
                </span>
                <span className="fsx-muted">
                  <span className="fsx-chip">{originLabel[c.origin]}</span>{' '}
                  {c.spec.detectors.length}×{c.spec.detectors.length} · {users} sample
                  {users === 1 ? '' : 's'}
                </span>
              </div>
            )
          })}
          {doc.compensationOrder.length === 0 && (
            <div className="fsx-faint" style={{ padding: 8 }}>
              No matrices yet.
            </div>
          )}
        </div>
        <div
          style={{
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            borderTop: '1px solid var(--fs-border)',
          }}
        >
          {acquisition && (
            <button
              type="button"
              className="fsx-btn"
              onClick={() => add(`${sample?.name} (acquisition)`, acquisition, 'acquisition')}
            >
              Add acquisition matrix
            </button>
          )}
          <button type="button" className="fsx-btn" onClick={() => setPasteOpen((o) => !o)}>
            Paste matrix…
          </button>
          <button
            type="button"
            className="fsx-btn"
            disabled={!sample}
            onClick={() => setShowControls(true)}
          >
            Compute from controls…
          </button>
        </div>
      </nav>

      <div className="fsx-comp-main">
        <div className="fsx-toolbar" role="toolbar" aria-label="Compensation actions">
          <div className="fsx-tabs" role="tablist" aria-label="Compensation and transforms">
            <button
              type="button"
              role="tab"
              className="fsx-tab"
              aria-selected={tab === 'compensation'}
              onClick={() => setTab('compensation')}
            >
              Compensation
            </button>
            <button
              type="button"
              role="tab"
              className="fsx-tab"
              aria-selected={tab === 'transforms'}
              onClick={() => setTab('transforms')}
            >
              Transforms
            </button>
          </div>
          {tab === 'compensation' && comp && (
            <>
              <input
                className="fsx-input"
                aria-label="Matrix name"
                value={comp.name}
                onChange={(e) =>
                  dispatch(
                    { type: 'updateCompensation', id: comp.id, name: e.target.value },
                    `compname:${comp.id}`,
                  )
                }
              />
              <button
                type="button"
                className="fsx-btn"
                disabled={!sample}
                onClick={() => assign(sample ? [sample.id] : [])}
              >
                Apply to {sample?.name ?? 'sample'}
              </button>
              <button type="button" className="fsx-btn" onClick={() => assign(groupIds)}>
                Apply to group
              </button>
              <button
                type="button"
                className="fsx-btn"
                disabled={!sample || sample.compensationId !== comp.id}
                onClick={() =>
                  sample &&
                  dispatch({
                    type: 'assignCompensation',
                    sampleIds: [sample.id],
                    compensationId: null,
                  })
                }
              >
                Unapply
              </button>
              <button
                type="button"
                className="fsx-btn"
                aria-label="Duplicate matrix"
                onClick={() => add(`${comp.name} copy`, comp.spec, 'manual')}
              >
                <Copy size={14} />
              </button>
              <button
                type="button"
                className="fsx-btn"
                aria-label="Export matrix as CSV"
                onClick={() =>
                  downloadBytes(
                    `${safeFileName(comp.name)}.csv`,
                    serializeMatrixCsv(comp.spec),
                    'text/csv',
                  )
                }
              >
                <Download size={14} />
              </button>
              <button
                type="button"
                className="fsx-btn fsx-btn-danger"
                aria-label="Delete matrix"
                onClick={() => dispatch({ type: 'removeCompensation', id: comp.id })}
              >
                <Trash2 size={14} />
              </button>
            </>
          )}
          {notice && (
            <span className={notice.kind === 'ok' ? 'fsx-muted' : 'fsx-error'} role="status">
              {notice.text}
            </span>
          )}
        </div>

        {tab === 'transforms' ? (
          <TransformsPanel />
        ) : (
          <div className="fsx-comp-body">
            {pasteOpen && (
              <section style={{ width: '100%' }} aria-label="Paste matrix">
                <textarea
                  className="fsx-paste"
                  aria-label="Matrix text"
                  placeholder={
                    'Header row of detector names, then one row per detector (CSV, TSV or FlowJo .mtx text)'
                  }
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                />
                <div className="fsx-toolbar" style={{ border: 0, padding: '6px 0' }}>
                  <button
                    type="button"
                    className="fsx-btn fsx-btn-primary"
                    onClick={() => {
                      importText(pasteText, 'Pasted matrix')
                      setPasteText('')
                      setPasteOpen(false)
                    }}
                  >
                    Add matrix
                  </button>
                  <button type="button" className="fsx-btn" onClick={() => setPasteOpen(false)}>
                    Cancel
                  </button>
                </div>
              </section>
            )}
            {showControls && sample && (
              <ControlsPanel
                samples={groupIds.flatMap((id) =>
                  doc.samples[id] ? [doc.samples[id] as SampleDoc] : [],
                )}
                onClose={() => setShowControls(false)}
                onDone={(id) => {
                  setSelectedComp(id)
                  setShowControls(false)
                }}
              />
            )}
            {comp ? (
              <>
                <MatrixEditor comp={comp} reference={acquisition} />
                {sample && pair && (
                  <div>
                    <h3 className="fsx-h" style={{ marginTop: 0 }}>
                      Preview · {sample.name}
                    </h3>
                    {sample.compensationId === comp.id ? (
                      <PairPlot sampleId={sample.id} xParam={pair.x} yParam={pair.y} />
                    ) : (
                      <p className="fsx-muted" style={{ maxWidth: 320 }}>
                        This matrix is not applied to {sample.name}, so the preview would show
                        different data.
                        <br />
                        <button
                          type="button"
                          className="fsx-btn"
                          style={{ marginTop: 6 }}
                          onClick={() => assign([sample.id])}
                        >
                          Apply to {sample.name}
                        </button>
                      </p>
                    )}
                  </div>
                )}
              </>
            ) : (
              !showControls &&
              !pasteOpen && (
                <div className="fs-empty" style={{ flex: 1, minHeight: 240 }}>
                  <h2>
                    {doc.compensationOrder.length ? 'Select a matrix' : 'No compensation yet'}
                  </h2>
                  <p>
                    FCS files that carry an acquisition matrix get one automatically. You can also
                    import, paste or compute one from single-stain controls.
                  </p>
                </div>
              )
            )}
          </div>
        )}
      </div>
    </div>
  )
}
