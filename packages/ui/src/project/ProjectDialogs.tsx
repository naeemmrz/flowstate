import { useAtom } from 'jotai'
import { FileText, X } from 'lucide-react'
import { type ReactNode, useEffect, useRef } from 'react'
import { openRecent } from './commands'
import { recentOpenAtom, unsavedAskAtom } from './dialogs'
import { stripExt } from './fileState'
import { forgetRecent, recentKey, useRecent } from './recent'
import './ui.css'
import './dialogs.css'

/** Modal on top of the app (native <dialog>: focus trap, Esc closes). */
function Modal(props: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="fs-modal"
      aria-labelledby="fs-modal-title"
      onCancel={(e) => {
        e.preventDefault()
        props.onClose()
      }}
    >
      <h2 id="fs-modal-title" className="fs-modal-title">
        {props.title}
      </h2>
      {props.children}
    </dialog>
  )
}

function UnsavedDialog() {
  const [ask] = useAtom(unsavedAskAtom)
  if (!ask) return null
  return (
    <Modal title={`Save changes to “${ask.name}”?`} onClose={() => ask.resolve('cancel')}>
      <p className="fs-modal-body">Your changes will be lost if you don't save them.</p>
      <div className="fs-modal-actions">
        <button type="button" className="fsx-btn" onClick={() => ask.resolve('discard')}>
          Don't save
        </button>
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={() => ask.resolve('cancel')}>
          Cancel
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          // biome-ignore lint/a11y/noAutofocus: default action of a modal question
          autoFocus
          onClick={() => ask.resolve('save')}
        >
          Save
        </button>
      </div>
    </Modal>
  )
}

/** Recently opened or saved projects, each reopenable; missing files can be removed. */
export function RecentProjects(props: { onOpen?: () => void }) {
  const list = useRecent((s) => s.list)
  const missing = useRecent((s) => s.missing)
  if (list.length === 0) return null
  return (
    <ul className="fs-recent" aria-label="Recent projects">
      {list.map((e) => {
        const gone = missing.includes(recentKey(e))
        return (
          <li key={recentKey(e)} data-missing={gone}>
            <FileText size={14} />
            <span className="fs-recent-name" title={e.path ?? e.name}>
              {stripExt(e.name)}
              {e.path && <span className="fs-recent-path">{e.path}</span>}
            </span>
            {gone ? (
              <span className="fsx-chip fsx-chip-bad">missing</span>
            ) : (
              <button
                type="button"
                className="fsx-btn"
                aria-label={`Continue ${stripExt(e.name)}`}
                onClick={() => {
                  props.onOpen?.()
                  void openRecent(e)
                }}
              >
                Continue
              </button>
            )}
            <button
              type="button"
              className="fsx-btn fsx-btn-ghost"
              aria-label={`Remove ${stripExt(e.name)} from recent projects`}
              onClick={() => void forgetRecent(e)}
            >
              <X size={13} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function RecentDialog() {
  const [open, setOpen] = useAtom(recentOpenAtom)
  const n = useRecent((s) => s.list.length)
  if (!open) return null
  return (
    <Modal title="Open recent project" onClose={() => setOpen(false)}>
      {n === 0 ? (
        <p className="fs-modal-body">No recent projects yet.</p>
      ) : (
        <RecentProjects onOpen={() => setOpen(false)} />
      )}
      <div className="fs-modal-actions">
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
    </Modal>
  )
}

export function ProjectDialogs() {
  return (
    <>
      <UnsavedDialog />
      <RecentDialog />
    </>
  )
}
