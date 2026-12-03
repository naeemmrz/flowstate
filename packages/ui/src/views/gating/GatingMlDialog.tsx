import type { Engine } from '@flowstate/engine'
import {
  type GateDoc,
  type GroupDoc,
  gatesForSample,
  type SampleDoc,
  treeOrder,
  type WorkspaceDoc,
} from '@flowstate/state'
import { useMemo, useState } from 'react'
import { Modal } from '../../design-system/components'
import { downloadBlob } from '../../export/download'
import { safeFile } from '../../export/filename'
import { type GatingMlComp, gatesToExport, gatingMl } from '../../export/gatingml'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** The sample's compensation for the file: its own FCS matrix is referred to as "FCS". */
export function gatingMlComp(doc: WorkspaceDoc, sample: SampleDoc): GatingMlComp | null {
  const c = sample.compensationId ? doc.compensations[sample.compensationId] : undefined
  if (!c || c.spec.detectors.length === 0) return null
  const fromFile =
    !!sample.spillover &&
    same(sample.spillover.detectors, c.spec.detectors) &&
    same(sample.spillover.values, c.spec.values)
  return { spec: c.spec, fromFile }
}

/** `$TIMESTEP` of the sample's time parameter (time is written in seconds). */
export function sampleTimeStep(sample: SampleDoc, param: string): number | undefined {
  if (sample.params.find((p) => p.name === param)?.kind !== 'time') return undefined
  const k = Object.keys(sample.keywords).find((x) => x.toUpperCase() === '$TIMESTEP')
  const v = k ? Number(sample.keywords[k]) : Number.NaN
  return Number.isFinite(v) && v > 0 ? v : undefined
}

/** The gates of a Gating-ML export: the group's, or this sample's version; all, or one subtree. */
export function gatingMlGates(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  group: GroupDoc,
  root: string | null,
  mine: boolean,
): GateDoc[] {
  const byId: Record<string, GateDoc> = mine
    ? Object.fromEntries(gatesForSample(doc, sample.id).map((g) => [g.id, g]))
    : group.gates
  const ordered = treeOrder(byId, group.gateOrder).flatMap((id) => byId[id] ?? [])
  return gatesToExport(ordered, root)
}

/** "Export gates as Gating-ML…": the whole tree or the selected gate, the group's or this sample's. */
export function GatingMlDialog({
  engine,
  doc,
  sample,
  group,
  selGate,
  onDone,
  onClose,
}: {
  engine: Engine
  doc: WorkspaceDoc
  sample: SampleDoc
  group: GroupDoc
  selGate: string | null
  onDone: (message: string) => void
  onClose: () => void
}) {
  const [onlySel, setOnlySel] = useState(false)
  const [mine, setMine] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const selName = selGate ? group.gates[selGate]?.name : undefined
  const root = onlySel && selGate ? selGate : null
  const gates = useMemo(
    () => gatingMlGates(doc, sample, group, root, mine),
    [doc, sample, group, root, mine],
  )
  const tailoredHere = Object.keys(group.tailored[sample.id] ?? {}).filter((id) =>
    gatingMlGates(doc, sample, group, root, false).some((g) => g.id === id),
  ).length
  const comp = gatingMlComp(doc, sample)
  const compName = sample.compensationId ? doc.compensations[sample.compensationId]?.name : null
  const file = safeFile(`${group.name}_gates`, 'xml', 'gates')

  const submit = async () => {
    if (gates.length === 0) return setErr('There are no gates to export.')
    setBusy(true)
    try {
      const res = await gatingMl({
        gates,
        comp,
        paramRange: (p) => sample.params.find((q) => q.name === p)?.range,
        timeStep: (p) => sampleTimeStep(sample, p),
        convert: (t, values, inverse) => engine.convert(t, values, inverse),
      })
      downloadBlob(file, new Blob([res.xml], { type: 'application/xml' }))
      const n = gates.length
      onDone(
        [`Saved ${file} (${n} gate${n === 1 ? '' : 's'}, Gating-ML 2.0)`, ...res.notes].join('. '),
      )
    } catch (e) {
      setErr(`Couldn't export the gates: ${e instanceof Error ? e.message : String(e)}`)
      setBusy(false)
    }
  }

  return (
    <Modal title="Export gates as Gating-ML" onClose={onClose} testId="gatingml-export">
      <form
        className="fs-preset"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="fs-preset-body">
          {selGate && selName && (
            <fieldset className="fs-preset-scope">
              <label>
                <input type="radio" checked={!onlySel} onChange={() => setOnlySel(false)} /> The
                whole gating tree of {group.name}
              </label>
              <label>
                <input
                  type="radio"
                  checked={onlySel}
                  data-testid="gatingml-selected"
                  onChange={() => setOnlySel(true)}
                />{' '}
                Only {selName} and the populations inside it (with the gates above it)
              </label>
            </fieldset>
          )}
          {tailoredHere > 0 && (
            <fieldset className="fs-preset-scope" data-testid="gatingml-tailored">
              <legend>
                {tailoredHere} gate{tailoredHere === 1 ? ' is' : 's are'} edited for {sample.name}{' '}
                only. Export the group gates or this sample's version?
              </legend>
              <label>
                <input type="radio" checked={!mine} onChange={() => setMine(false)} /> The group
                gates (shared by every sample)
              </label>
              <label>
                <input
                  type="radio"
                  checked={mine}
                  data-testid="gatingml-sample"
                  onChange={() => setMine(true)}
                />{' '}
                This sample's version
              </label>
            </fieldset>
          )}
          <p className="fs-hint">
            {gates.length} gate{gates.length === 1 ? '' : 's'} as an ISAC Gating-ML 2.0 file for
            FlowJo, FlowKit, FlowState and other programs. Coordinates are on each gate's scale;
            compensation:{' '}
            {comp
              ? comp.fromFile
                ? "the FCS file's own matrix"
                : `“${compName ?? 'matrix'}”, written into the file`
              : 'none'}
            .
          </p>
          {err && (
            <p className="fs-preset-warn" role="alert">
              {err}
            </p>
          )}
        </div>
        <div className="fs-modal-actions">
          <button type="button" className="fsx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="fsx-btn fsx-btn-primary"
            disabled={busy || gates.length === 0}
            data-testid="gatingml-ok"
          >
            Export {file}
          </button>
        </div>
      </form>
    </Modal>
  )
}
