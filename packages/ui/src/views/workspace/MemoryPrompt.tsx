import { useEffect, useState } from 'react'
import { Modal } from '../../design-system/components'
import {
  type DuplicateCheck,
  type DuplicateChoice,
  type MemoryCheck,
  type MemoryChoice,
  registerDuplicatePrompt,
  registerMemoryPrompt,
} from '../../runtime'
import { fmtGB as GB } from '../../shell/resources'
import { ordinal } from './samples'

/** "a, b and c" (at most `max` names, then "and n more"). */
export function nameList(names: string[], max = 4): string {
  const shown = names.slice(0, max)
  const more = names.length - shown.length
  if (more > 0) return `${shown.join(', ')} and ${more} more`
  return shown.length > 1
    ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
    : (shown[0] ?? '')
}

/**
 * One question per import whose files would not fit in the browser engine's memory: load all
 * the same, subsample every file alike, load only the first ones that fit, or none.
 */
export function MemoryPrompt() {
  const [ask, setAsk] = useState<{ c: MemoryCheck; resolve: (v: MemoryChoice) => void } | null>(
    null,
  )
  useEffect(() => registerMemoryPrompt((c) => new Promise((resolve) => setAsk({ c, resolve }))), [])
  if (!ask) return null
  const { c } = ask
  const done = (v: MemoryChoice) => {
    ask.resolve(v)
    setAsk(null)
  }
  const single = c.files.length === 1
  const one = c.files[0]
  const events = c.files.reduce((n, f) => n + f.events, 0)
  const kept = c.every ? c.files.reduce((n, f) => n + Math.ceil(f.events / (c.every ?? 1)), 0) : 0
  const title =
    single && one
      ? `${one.name} is very large`
      : `${c.files.length} files need more memory than the browser engine has`
  return (
    <Modal
      title={title}
      onClose={() => done('skip')}
      testId="memory-prompt"
      className="fsx-mem-prompt"
      wide={!single}
    >
      <p className="fs-modal-body">
        {single && one
          ? `${one.events.toLocaleString()} events × ${one.params} parameters`
          : `${events.toLocaleString()} events in ${c.files.length} files`}{' '}
        would bring the browser engine that holds the samples to about {GB(c.estimate)} of memory
        {c.loaded > 0
          ? `, counting the ${GB(c.loaded)} the samples already in the project take`
          : ''}
        . It can use about {GB(c.budget)} (the memory meter in the status bar shows the same
        figure); beyond that plots and analyses may fail for lack of memory.
        {!single && c.culprits.length > 0 && (
          <>
            {' '}
            It does not fit because of{' '}
            <strong data-testid="memory-culprits">{nameList(c.culprits)}</strong>.
          </>
        )}
        {!c.canLoadAll && ' All events cannot be loaded here at all.'}
      </p>
      {c.every && (
        <p className="fs-modal-body">
          A subsample keeps every {ordinal(c.every)} event of {single ? 'the file' : 'every file'} (
          {kept.toLocaleString()} events), spread evenly over the acquisition
          {single ? '' : ', so the files stay comparable'}. Counts then come from those events only.
          The full files are still stored with the project.
        </p>
      )}
      <div className="fs-modal-actions fsx-mem-actions">
        <button type="button" className="fsx-btn" onClick={() => done('skip')}>
          {single ? "Don't import" : 'Cancel import'}
        </button>
        <span className="fsx-spacer" />
        {c.canLoadAll && (
          <button
            type="button"
            className="fsx-btn"
            data-autofocus={c.every ? undefined : true}
            onClick={() => done('load')}
          >
            Load all events anyway
          </button>
        )}
        {!single && c.fitFirst > 0 && (
          <button type="button" className="fsx-btn" onClick={() => done('first')}>
            {c.fitFirst === 1
              ? 'Load only the first file'
              : `Load only the first ${c.fitFirst} files`}
          </button>
        )}
        {c.every && (
          <button
            type="button"
            className="fsx-btn fsx-btn-primary"
            data-autofocus
            onClick={() => done('subsample')}
          >
            {single ? 'Load a subsample' : `Subsample all ${c.files.length} files`}
          </button>
        )}
      </div>
    </Modal>
  )
}

/** Files of an import that are already in the project: skip them (default), replace or keep both. */
export function DuplicatePrompt() {
  const [ask, setAsk] = useState<{
    c: DuplicateCheck
    resolve: (v: DuplicateChoice) => void
  } | null>(null)
  useEffect(
    () => registerDuplicatePrompt((c) => new Promise((resolve) => setAsk({ c, resolve }))),
    [],
  )
  if (!ask) return null
  const { names } = ask.c
  const done = (v: DuplicateChoice) => {
    ask.resolve(v)
    setAsk(null)
  }
  const n = names.length
  return (
    <Modal
      title={
        n === 1 ? `${names[0]} is already in the project` : `${n} files are already in the project`
      }
      onClose={() => done('skip')}
      testId="duplicate-prompt"
      className="fsx-mem-prompt"
    >
      <p className="fs-modal-body">
        {n === 1 ? 'A sample' : 'Samples'} with the same name and event count exist
        {n === 1 ? 's' : ''} already{n > 1 ? `: ${nameList(names)}` : ''}. Replace keeps{' '}
        {n === 1 ? 'its' : 'their'} gates, group and tags and loads the data from the new file
        {n === 1 ? '' : 's'}.
      </p>
      <div className="fs-modal-actions fsx-mem-actions">
        <button type="button" className="fsx-btn" onClick={() => done('keep')}>
          Keep both
        </button>
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={() => done('replace')}>
          Replace
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          data-autofocus
          onClick={() => done('skip')}
        >
          Skip {n === 1 ? 'it' : 'them'}
        </button>
      </div>
    </Modal>
  )
}
