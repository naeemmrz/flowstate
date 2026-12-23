import {
  type AutosaveEntry,
  autosaveFileKey,
  claimedDoc,
  type DamagedEntry,
  discardDamaged,
  docsOpenElsewhere,
  getStored,
  listAutosaves,
  listDamaged,
  readDamaged,
  takeQuarantined,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { FileText, FileWarning, History, X } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { trapTab } from '../design-system/components'
import { settings, useSettings } from '../shell/settings'
import { autosaveRestored } from '../shell/useAutosave'
import { downloadRaw, newProject, openAutosave, openProject, openRecent } from './commands'
import {
  heldProjectAtom,
  projectNotesAtom,
  quarantineNoticeAtom,
  recentOpenAtom,
  unsavedAskAtom,
} from './dialogs'
import { projectName, stripExt, suggestProjectName, useProjectFile } from './fileState'
import { forgetRecent, recentKey, useRecent } from './recent'
import './ui.css'
import './dialogs.css'
import { inTabFrame } from '../tabs/frame'

/** Modal on top of the app (native <dialog>: focus trap, Esc closes). */
function Modal(props: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    // showModal() moves focus to the first button; the dialog's default action (marked
    // data-autofocus) is where it belongs, so Enter never picks "Don't save" by accident
    d?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
  }, [])
  return (
    <dialog
      ref={ref}
      className="fs-modal"
      aria-labelledby="fs-modal-title"
      onKeyDown={trapTab}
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
      {/* true either way: closing or replacing the project writes its autosave first */}
      <p className="fs-modal-body" data-testid="unsaved-note">
        These changes are not saved to a file. The autosave keeps them in Open recent.
      </p>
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
          data-autofocus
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
/**
 * What an autosaved session is called in the list: the file it was saved to or opened from, else
 * the project's name (its one group or first sample), never "Untitled" when it has a name.
 */
async function sessionLabel(e: AutosaveEntry): Promise<string> {
  const meta = await getStored<{ name?: string; label?: string }>(autosaveFileKey(e.docId)).catch(
    () => undefined,
  )
  if (meta?.name) return stripExt(meta.name)
  if (meta?.label) return meta.label
  return e.name && e.name !== 'Untitled' ? e.name : ''
}

function RecoverableSessions(props: { onOpen: () => void }) {
  const [list, setList] = useState<
    { e: AutosaveEntry; elsewhere: boolean; label: string }[] | null
  >(null)
  const current = useWorkspace((s) => s.doc.id)
  useEffect(() => {
    let live = true
    void Promise.all([listAutosaves(), docsOpenElsewhere()])
      .then(async ([index, open]) => {
        // an empty project (a new tab's) is nothing to recover
        const kept = [...index].filter((e) => e.samples > 0).sort((a, b) => b.savedAt - a.savedAt)
        const labels = await Promise.all(kept.map((e) => sessionLabel(e)))
        if (live)
          setList(kept.map((e, i) => ({ e, elsewhere: open.has(e.docId), label: labels[i] ?? '' })))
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
        {list.map(({ e, elsewhere, label }) => {
          const here = e.docId === current || e.docId === claimedDoc()
          const n = `${e.samples} sample${e.samples === 1 ? '' : 's'}`
          const name = label || e.name || 'Untitled'
          return (
            <li key={e.docId} data-testid="session-row">
              <History size={14} />
              <span className="fs-recent-name" title={e.filePath ?? name}>
                {name}
                <span className="fs-recent-path">
                  {n} · saved {when(e.savedAt)}
                  {here ? ' · open in this tab' : elsewhere ? ' · open in another tab' : ''}
                </span>
              </span>
              {!here && (
                <button
                  type="button"
                  className="fsx-btn"
                  aria-label={`${elsewhere ? 'Open a copy of' : 'Open'} ${name} (${n})`}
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

/** Autosaves that failed their checks: never loaded, kept until downloaded or discarded. */
function DamagedSessions() {
  const [list, setList] = useState<DamagedEntry[]>([])
  const refresh = useCallback(
    () =>
      void listDamaged().then(
        (l) => setList(l),
        () => setList([]),
      ),
    [],
  )
  useEffect(refresh, [refresh])
  if (list.length === 0) return null
  return (
    <>
      <h3 className="fs-recent-head">Damaged sessions</h3>
      <ul className="fs-recent" aria-label="Damaged sessions">
        {list.map((e) => (
          <li key={e.docId} data-testid="damaged-row">
            <FileWarning size={14} />
            <span className="fs-recent-name" title={e.reason}>
              {e.name || 'Untitled'}
              <span className="fs-recent-path">
                damaged · {e.reason} · set aside {when(e.savedAt)}
              </span>
            </span>
            <button
              type="button"
              className="fsx-btn"
              aria-label={`Download damaged ${e.name || 'Untitled'}`}
              onClick={() => void readDamaged(e.docId).then((raw) => downloadRaw(raw, e.name))}
            >
              Download
            </button>
            <button
              type="button"
              className="fsx-btn fsx-btn-ghost"
              aria-label={`Discard damaged ${e.name || 'Untitled'}`}
              onClick={() => void discardDamaged(e.docId).then(refresh, refresh)}
            >
              Discard
            </button>
          </li>
        ))}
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
      void Promise.all([listAutosaves(), listDamaged()]).then(
        ([l, d]) => setSessions(l.length + d.length),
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
      <DamagedSessions />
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

/** What was repaired when the project opened. */
function RepairNotes() {
  const [notes, setNotes] = useAtom(projectNotesAtom)
  if (!notes) return null
  return (
    <Modal title={`Opened “${notes.name}” with repairs`} onClose={() => setNotes(null)}>
      <p className="fs-modal-body">
        Parts of this project could not be read. They were left out; the rest opened normally.
      </p>
      <ul className="fs-modal-list" data-testid="repair-notes">
        {notes.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      <div className="fs-modal-actions">
        <span className="fsx-spacer" />
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          // biome-ignore lint/a11y/noAutofocus: only action of the dialog
          autoFocus
          data-autofocus
          onClick={() => setNotes(null)}
        >
          OK
        </button>
      </div>
    </Modal>
  )
}

/** Damaged autosaves set aside on start: say so once. */
function QuarantineNotice() {
  const [list, setList] = useAtom(quarantineNoticeAtom)
  const [, setRecent] = useAtom(recentOpenAtom)
  useEffect(() => {
    void autosaveRestored.then(() => {
      const q = takeQuarantined()
      if (q.length > 0) setList(q)
    })
  }, [setList])
  if (list.length === 0) return null
  const first = list[0] as DamagedEntry
  return (
    <div className="fs-held-notice" role="alert" data-testid="quarantine-notice">
      <span>
        {list.length === 1
          ? `The autosaved project “${first.name || 'Untitled'}” could not be restored and was set aside: ${first.reason}`
          : `${list.length} autosaved projects could not be restored and were set aside.`}{' '}
        This tab started a new project.
      </span>
      <button
        type="button"
        className="fsx-btn fsx-btn-primary"
        onClick={() => {
          setList([])
          setRecent(true)
        }}
      >
        Download or discard…
      </button>
      <button
        type="button"
        className="fsx-btn fsx-btn-ghost"
        aria-label="Dismiss"
        onClick={() => setList([])}
      >
        <X size={13} />
      </button>
    </div>
  )
}

/** On start with a session from last time: continue it, start a new project, or open a file. */
function StartDialog() {
  const [open, setOpen] = useState(false)
  const [always, setAlways] = useState(false)
  const setRecent = useSetAtom(recentOpenAtom)
  const doc = useWorkspace((s) => s.doc)
  const file = useProjectFile((s) => s.file)
  const startId = useRef<string | null>(null)
  useEffect(() => {
    let live = true
    void autosaveRestored.then(() => {
      const d = useWorkspace.getState().doc
      if (!live || settings().startup !== 'ask' || d.sampleOrder.length === 0) return
      // in FlowState's tabs only the first tab of a fresh start asks, not every restored tab
      if (inTabFrame() && new URLSearchParams(window.location.search).get('start') !== '1') return
      startId.current = d.id
      setOpen(true)
    })
    return () => {
      live = false
    }
  }, [])
  // another project took its place (a file opened from outside): nothing to ask any more
  useEffect(() => {
    if (open && startId.current && doc.id !== startId.current) setOpen(false)
  }, [open, doc.id])
  if (!open) return null
  const done = () => {
    if (always) useSettings.getState().set({ startup: 'continue' })
    setOpen(false)
  }
  const n = doc.sampleOrder.length
  return (
    <Modal title="Welcome back" onClose={done}>
      <p className="fs-modal-body" data-testid="start-dialog">
        Your last session,{' '}
        <strong>{file || doc.name ? projectName(file, doc) : suggestProjectName(doc)}</strong>, is
        already open behind this window, with {n} sample
        {n === 1 ? '' : 's'}.{' '}
        {file?.path
          ? `It is saved in ${file.path}`
          : file?.name
            ? `Its file is ${file.name}`
            : 'It is not saved to a file yet'}
        . Continue keeps it as it is, or start something else.
      </p>
      <label className="fs-modal-check">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
        <span>Always continue where I left off (change it in Settings)</span>
      </label>
      <div className="fs-modal-actions">
        <button
          type="button"
          className="fsx-btn"
          onClick={() => {
            done()
            void newProject()
          }}
        >
          New project
        </button>
        <button
          type="button"
          className="fsx-btn"
          onClick={() => {
            done()
            void openProject()
          }}
        >
          Open file…
        </button>
        <button
          type="button"
          className="fsx-btn"
          onClick={() => {
            done()
            setRecent(true)
          }}
        >
          Recent…
        </button>
        <span className="fsx-spacer" />
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          // biome-ignore lint/a11y/noAutofocus: default action of a modal question
          autoFocus
          data-autofocus
          onClick={done}
        >
          Continue
        </button>
      </div>
    </Modal>
  )
}

export function ProjectDialogs() {
  return (
    <>
      <StartDialog />
      <UnsavedDialog />
      <RecentDialog />
      <HeldNotice />
      <RepairNotes />
      <QuarantineNotice />
    </>
  )
}
