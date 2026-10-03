import { useWorkspace } from '@flowstate/state'
import { useAtomValue, useSetAtom } from 'jotai'
import { FileUp } from 'lucide-react'
import { type DragEvent, useCallback, useState } from 'react'
import { toastAtom, viewAtom } from './atoms'
import { useEngine } from './EngineProvider'

const titles: Record<string, string> = {
  workspace: 'Workspace',
  gating: 'Gating',
  layout: 'Layout editor',
  tables: 'Table editor',
  compensation: 'Compensation & transforms',
  analysis: 'Advanced analysis',
  qc: 'QC dashboard',
  settings: 'Settings',
}

export function Stage() {
  const view = useAtomValue(viewAtom)
  return (
    <main className="fs-stage" aria-label={titles[view]}>
      <header className="fs-stage-tabs">
        <span className="fs-tab fs-tab-active">{titles[view]}</span>
      </header>
      <div className="fs-stage-body">
        {view === 'workspace' ? <WorkspaceView /> : <EmptyView name={titles[view] ?? view} />}
      </div>
    </main>
  )
}

function EmptyView({ name }: { name: string }) {
  return (
    <div className="fs-empty">
      <h2>{name}</h2>
      <p>Coming in a later milestone. Press ⌘K to see what is available now.</p>
    </div>
  )
}

function WorkspaceView() {
  const engine = useEngine()
  const { doc, dispatch } = useWorkspace()
  const setToast = useSetAtom(toastAtom)
  const [dragging, setDragging] = useState(false)

  const importFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!engine) return
      for (const file of files) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer())
          const s = await engine.summarizeFcs(bytes)
          dispatch({
            type: 'addSample',
            sample: {
              id: crypto.randomUUID(),
              name: file.name,
              eventCount: s.n_events,
              parameterNames: s.parameters.map((p) => p.name),
              keywords: {
                $CYT: s.cytometer ?? '',
                $DATATYPE: s.datatype ?? '',
                FCSVERSION: s.version,
              },
            },
          })
        } catch (err) {
          setToast({
            id: Date.now(),
            text: `${file.name}: ${err instanceof Error ? err.message : String(err)}`,
          })
        }
      }
    },
    [engine, dispatch, setToast],
  )

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    void importFiles(e.dataTransfer.files)
  }

  return (
    <section
      aria-label="Sample import"
      className={`fs-dropzone${dragging ? ' fs-dropzone-active' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {doc.sampleOrder.length === 0 ? (
        <div className="fs-empty">
          <FileUp size={28} />
          <h2>Drop FCS files here</h2>
          <p>
            or{' '}
            <label className="fs-link">
              choose files
              <input
                type="file"
                accept=".fcs,.lmd"
                multiple
                hidden
                onChange={(e) => e.target.files && void importFiles(e.target.files)}
              />
            </label>
            . Files are parsed locally; nothing is uploaded.
          </p>
        </div>
      ) : (
        <table className="fs-table">
          <thead>
            <tr>
              <th>Name</th>
              <th className="fs-num">Events</th>
              <th className="fs-num">Parameters</th>
              <th>Cytometer</th>
              <th>Version</th>
            </tr>
          </thead>
          <tbody>
            {doc.sampleOrder.map((id) => {
              const s = doc.samples[id]
              if (!s) return null
              return (
                <tr key={id}>
                  <td>{s.name}</td>
                  <td className="fs-num">{s.eventCount.toLocaleString()}</td>
                  <td className="fs-num">{s.parameterNames.length}</td>
                  <td>{s.keywords.$CYT}</td>
                  <td>{s.keywords.FCSVERSION}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </section>
  )
}
