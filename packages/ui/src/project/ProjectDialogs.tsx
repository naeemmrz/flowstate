import {
  type AutosaveEntry,
  claimedDoc,
  docsOpenElsewhere,
  listAutosaves,
  useWorkspace,
} from '@flowstate/state'
import { useAtom } from 'jotai'
import { FileText, History, X } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { openAutosave, openRecent } from './commands'
import { heldProjectAtom, recentOpenAtom, unsavedAskAtom } from './dialogs'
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

const when = (t: number) =>
  t > 0
    ? new Date(t).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : 'earlier'

/** Autosaved sessions (one per project worked on in this browser), with where each is open. */
function RecoverableSessions(props: { onOpen: () => void }) {
  const [list, setList] = useState<{ e: AutosaveEntry; elsewhere: boolean }[] | null>(null)
  const current = useWorkspace((s) => s.doc.id)
  useEffect(() => {
    let live = true
    void Promise.all([listAutosaves(), docsOpenElsewhere()])
      .then(([index, open]) => {
        if (live)
          setList(
            [...index]
              .sort((a, b) => b.savedAt - a.savedAt)
              .map((e) => ({ e, elsewhere: open.has(e.docId) })),
          )
      })
      .catch(() => live && setList([]))
    return () => {
      live = false
    }
  }, [])
  if (!list || list.length === 0) return null
  return (
    <>
      <h3 className="fs-recent-head">Recoverable sessions</h3>
      <ul className="fs-recent" aria-label="Recoverable sessions">
        {list.map(({ e, elsewhere }) => {
          const here = e.docId === current || e.docId === claimedDoc()
          const n = `${e.samples} sample${e.samples === 1 ? '' : 's'}`
          return (
            <li key={e.docId} data-testid="session-row">
              <History size={14} />
              <span className="fs-recent-name" title={e.filePath ?? e.name}>
                {e.name || 'Untitled'}
                <span className="fs-recent-path">
                  {n} · saved {when(e.savedAt)}
                  {here ? ' · open in this tab' : elsewhere ? ' · open in another tab' : ''}
                </span>
              </span>
              {!here && (
                <button
                  type="button"
                  className="fsx-btn"
                  aria-label={`${elsewhere ? 'Open a copy of' : 'Open'} ${e.name || 'Untitled'} (${n})`}
                  data-tip={
                    elsewhere
                      ? 'Open in another tab: this tab gets its own copy (the FCS data is shared)'
                      : undefined
                  }
                  onClick={() => {
                    props.onOpen()
                    void openAutosave(e, elsewhere)
                  }}
                >
                  {elsewhere ? 'Open a copy' : 'Open'}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

function RecentDialog() {
  const [open, setOpen] = useAtom(recentOpenAtom)
  const n = useRecent((s) => s.list.length)
  const [sessions, setSessions] = useState(0)
  useEffect(() => {
    if (open)
      void listAutosaves().then(
        (l) => setSessions(l.length),
        () => setSessions(0),
      )
  }, [open])
  if (!open) return null
  return (
    <Modal title="Open recent project" onClose={() => setOpen(false)}>
      {n === 0 && sessions === 0 ? (
        <p className="fs-modal-body">No recent projects yet.</p>
      ) : (
        <RecentProjects onOpen={() => setOpen(false)} />
      )}
      <RecoverableSessions onOpen={() => setOpen(false)} />
      <div className="fs-modal-actions">
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
    </Modal>
  )
}

/** This tab started empty because its last project is open in another tab. */
function HeldNotice() {
  const [held, setHeld] = useAtom(heldProjectAtom)
  if (!held) return null
  const n = `${held.samples} sample${held.samples === 1 ? '' : 's'}`
  return (
    <div className="fs-held-notice" role="status" data-testid="held-notice">
      <span>
        Your last project is open in another tab (“{held.name || 'Untitled'}”, {n}). This tab
        started a new project.
      </span>
      <button
        type="button"
        className="fsx-btn fsx-btn-primary"
        onClick={() => void openAutosave(held, true)}
      >
        Open a copy here
      </button>
      <button
        type="button"
        className="fsx-btn fsx-btn-ghost"
        aria-label="Dismiss"
        onClick={() => setHeld(null)}
      >
        <X size={13} />
      </button>
    </div>
  )
}

export function ProjectDialogs() {
  return (
    <>
      <UnsavedDialog />
      <RecentDialog />
      <HeldNotice />
    </>
  )
}
