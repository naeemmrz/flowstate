import { useEffect, useRef, useState } from 'react'
import { type MemoryCheck, type MemoryChoice, registerMemoryPrompt } from '../../runtime'
import { ordinal } from './samples'

const GB = (n: number) => `${(n / 1e9).toFixed(1)} GB`

/** Asks before a file whose estimated memory would exceed what the browser engine can hold. */
export function MemoryPrompt() {
  const [ask, setAsk] = useState<{ c: MemoryCheck; resolve: (v: MemoryChoice) => void } | null>(
    null,
  )
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => registerMemoryPrompt((c) => new Promise((resolve) => setAsk({ c, resolve }))), [])
  useEffect(() => {
    const d = ref.current
    if (ask && d && !d.open) d.showModal()
  }, [ask])
  if (!ask) return null
  const { c } = ask
  const done = (v: MemoryChoice) => {
    ask.resolve(v)
    setAsk(null)
  }
  const kept = Math.ceil(c.events / c.every)
  return (
    <dialog
      ref={ref}
      className="fs-modal"
      aria-labelledby="fs-mem-title"
      data-testid="memory-prompt"
      onCancel={(e) => {
        e.preventDefault()
        done('skip')
      }}
    >
      <h2 id="fs-mem-title" className="fs-modal-title">
        {c.name} is very large
      </h2>
      <p className="fs-modal-body">
        {c.events.toLocaleString()} events × {c.params} parameters need about {GB(c.estimate)} of
        memory
        {c.loaded > 0 ? `, on top of ${GB(c.loaded)} for the samples already loaded` : ''}. The
        browser engine can use about {GB(c.budget)}; beyond that the tab may slow down or crash.
      </p>
      <p className="fs-modal-body">
        A subsample keeps every {ordinal(c.every)} event ({kept.toLocaleString()} events), spread
        evenly over the acquisition. The full file is still stored with the project.
      </p>
      <div className="fs-modal-actions">
        <button type="button" className="fsx-btn" onClick={() => done('skip')}>
          Don't import
        </button>
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={() => done('load')}>
          Load all events anyway
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          // biome-ignore lint/a11y/noAutofocus: default action of a modal question
          autoFocus
          onClick={() => done('subsample')}
        >
          Load a subsample
        </button>
      </div>
    </dialog>
  )
}
