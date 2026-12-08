import {
  type GroupRule,
  newGroup,
  newId,
  type SampleDoc,
  useWorkspace,
  type WorkspaceDoc,
} from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { type KeyboardEvent, useMemo, useState } from 'react'
import { Modal, middleEllipsis } from '../../design-system/components'
import '../../project/dialogs.css'
import { formatShortcut } from '../../commands/registry'
import { selectedGroupAtom, toastAtom } from '../../shell/atoms'
import {
  describeRule,
  fieldLabel,
  fieldValues,
  planRule,
  ruleError,
  ruleFields,
  ruleMatcher,
} from './groupRules'
import { applyTreeMove, type MoveMode, planTreeMove } from './groupTree'
import { groupLabel, uniqueName } from './samples'
import { wsDialogAtom } from './state'

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`

/** Whichever workspace dialog is open. */
export function WorkspaceDialogs() {
  const [dialog, setDialog] = useAtom(wsDialogAtom)
  if (!dialog) return null
  const close = () => setDialog(null)
  return dialog.kind === 'move' ? (
    <MoveDialog sampleIds={dialog.sampleIds} to={dialog.to} onClose={close} />
  ) : (
    <RuleDialog groupId={dialog.groupId} onClose={close} />
  )
}

/**
 * Move samples to another group as one undo step; returns a message for the toast. A destination
 * without gates gets a copy of the source tree (unless `mode` is 'empty'); with a different tree
 * `mode` decides (default: keep).
 */
export function moveSamplesTo(
  sampleIds: string[],
  groupId: string,
  mode: MoveMode = 'keep',
  key = `move:${Date.now()}`,
): string {
  const { doc, dispatch } = useWorkspace.getState()
  const ids = sampleIds.filter((id) => doc.samples[id] && doc.samples[id]?.groupId !== groupId)
  const name = groupLabel(doc.groups[groupId]?.name ?? '')
  if (ids.length === 0) return `Already in ${name}`
  const plan = planTreeMove(doc, ids, groupId)
  dispatch({ type: 'moveSamples', sampleIds: ids, groupId }, key, { label: `Move to ${name}` })
  const gates = applyTreeMove(plan, mode, (c) => dispatch(c, key), name)
  return `Moved ${plural(ids.length, 'sample')} to ${name}${gates ? ` · ${gates}` : ''} · ${formatShortcut('mod+z')} to undo`
}

/**
 * Whether moving `ids` to `groupId` (or to a new group, when `groupId` is null) needs a question
 * first: the destination has no gates and would get a copy, or has a different tree.
 */
export function moveNeedsAsk(doc: WorkspaceDoc, ids: string[], groupId: string | null): boolean {
  return !!movePlan(doc, ids, groupId)
}

/** `planTreeMove`, also for a group not created yet (`groupId` null: an empty new group). */
function movePlan(doc: WorkspaceDoc, ids: string[], groupId: string | null, name = '') {
  if (groupId) return planTreeMove(doc, ids, groupId)
  const tmp = '\u0000new'
  return planTreeMove({ ...doc, groups: { ...doc.groups, [tmp]: newGroup(tmp, name) } }, ids, tmp)
}

/**
 * "Move to group": number keys or arrows + Enter pick a group; a new group can be named inline.
 * Before gates are copied or replaced the dialog asks (`to` opens it on that question).
 */
function MoveDialog({
  sampleIds,
  to,
  onClose,
}: {
  sampleIds: string[]
  to?: string | undefined
  onClose: () => void
}) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const setToast = useSetAtom(toastAtom)
  const [newName, setNewName] = useState('')
  /** The destination whose gates the user is asked about ('' for the new group being named). */
  const [ask, setAsk] = useState<string | null>(to ?? null)
  const ids = sampleIds.filter((id) => doc.samples[id])
  const from = new Set(ids.map((id) => doc.samples[id]?.groupId))
  const only = from.size === 1 ? [...from][0] : null
  const groups = doc.groupOrder.flatMap((g) => (doc.groups[g] ? [doc.groups[g]] : []))
  const count = (gid: string) => Object.values(doc.samples).filter((s) => s.groupId === gid).length
  const done = (text: string) => {
    setToast({ id: Date.now(), text })
    onClose()
  }
  const pick = (gid: string, mode?: MoveMode) => {
    if (!mode && planTreeMove(doc, ids, gid)) return setAsk(gid)
    done(moveSamplesTo(ids, gid, mode ?? 'keep'))
  }
  const newGroupName = () =>
    uniqueName(
      newName.trim(),
      groups.map((g) => g.name),
    )
  const create = (mode?: MoveMode) => {
    if (!newName.trim()) return
    if (!mode && movePlan(doc, ids, null)) return setAsk('')
    const name = newGroupName()
    const id = newId()
    const key = `move-new:${id}`
    dispatch({ type: 'addGroup', id, name }, key, { label: `New group ${name}` })
    const text = moveSamplesTo(ids, id, mode ?? 'keep', key).replace(' to ', ' to new group ')
    done(text.replace(/ · \S+ to undo$/, ''))
  }
  const onKey = (e: KeyboardEvent<HTMLFieldSetElement>) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return
    const n = Number(e.key)
    if (Number.isInteger(n) && n >= 1 && n <= 9) {
      const g = groups[n - 1]
      if (g) {
        // The key must not reach the app's view shortcuts (1-7) once the dialog has closed.
        e.preventDefault()
        e.stopPropagation()
        pick(g.id)
      }
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const btns = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-group]')]
    const i = btns.indexOf(document.activeElement as HTMLButtonElement)
    const next = btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]
    e.preventDefault()
    next?.focus()
  }
  const firstOther = groups.find((g) => g.id !== only)?.id
  const askPlan = ask === null ? null : movePlan(doc, ids, ask || null, newGroupName())
  const choose = (mode: MoveMode) => (ask ? pick(ask, mode) : create(mode))
  if (ask !== null && askPlan) {
    const src = groupLabel(askPlan.source.name)
    const dest = ask ? groupLabel(askPlan.dest.name) : newGroupName()
    // a long group name is shortened in the middle on a button (in full in the text above it)
    const srcB = middleEllipsis(src, 24)
    const destB = middleEllipsis(dest, 24)
    const nSrc = plural(askPlan.source.gateOrder.length, 'gate')
    const back = (
      <button type="button" className="fsx-btn" onClick={() => (to ? onClose() : setAsk(null))}>
        {to ? 'Cancel' : 'Back'}
      </button>
    )
    if (askPlan.copy)
      return (
        <Modal title="Gates for the moved samples" onClose={onClose} testId="move-dialog">
          <p data-testid="move-gates-ask">
            {dest} has no gates. Copy the {nSrc} of {src} to it? The copy is separate: a later
            change to a gate in {src} does not reach {dest} (select the gates and use Apply to all
            groups to bring it over).
          </p>
          <div className="fs-modal-actions fsx-move-ask">
            {back}
            <span className="fsx-spacer" />
            <button
              type="button"
              className="fsx-btn"
              title={destB === dest ? undefined : `Start ${dest} with no gates`}
              onClick={() => choose('empty')}
            >
              Start {destB} with no gates
            </button>
            <button
              type="button"
              className="fsx-btn fsx-btn-primary"
              data-autofocus
              onClick={() => choose('keep')}
            >
              Copy {nSrc}
            </button>
          </div>
        </Modal>
      )
    return (
      <Modal title="Gates in the destination group" onClose={onClose} testId="move-dialog">
        <p data-testid="move-gates-ask">
          {dest} already has its own gates ({plural(askPlan.dest.gateOrder.length, 'gate')}),
          different from the {nSrc} of {src}.
        </p>
        <div className="fs-modal-actions fsx-move-ask">
          {back}
          <span className="fsx-spacer" />
          <button
            type="button"
            className="fsx-btn"
            data-autofocus
            title={destB === dest ? undefined : `Keep ${dest}'s gates`}
            onClick={() => choose('keep')}
          >
            Keep {destB}'s gates
          </button>
          <button
            type="button"
            className="fsx-btn fsx-btn-primary"
            title={srcB === src ? undefined : `Replace with ${src}'s gates`}
            onClick={() => choose('replace')}
          >
            Replace with {srcB}'s gates
          </button>
        </div>
      </Modal>
    )
  }
  return (
    <Modal
      title={`Move ${ids.length === 1 ? `“${doc.samples[ids[0] as string]?.name}”` : plural(ids.length, 'sample')} to group`}
      onClose={onClose}
      testId="move-dialog"
    >
      <p className="fsx-muted" data-testid="move-gates-note" style={{ margin: '0 0 8px' }}>
        Each group has its own gate tree. The moved samples use the destination's gates; if it has
        none or different ones, you are asked whether to copy their current group's gates.
      </p>
      <fieldset className="fsx-move-list" aria-label="Groups" onKeyDown={onKey}>
        {groups.map((g, i) => (
          <button
            key={g.id}
            type="button"
            className="fsx-btn fsx-move-item"
            data-group={g.id}
            aria-current={g.id === only || undefined}
            disabled={g.id === only}
            {...(g.id === firstOther ? { 'data-autofocus': true } : {})}
            onClick={() => pick(g.id)}
          >
            <kbd className="fsx-move-key">{i < 9 ? i + 1 : ''}</kbd>
            <span className="fsx-move-name">{groupLabel(g.name)}</span>
            {g.controls && <span className="fsx-chip">controls</span>}
            <span className="fsx-faint fs-num">
              {g.id === only ? 'current' : plural(count(g.id), 'sample')}
            </span>
          </button>
        ))}
      </fieldset>
      <div className="fs-modal-actions" style={{ marginTop: 10 }}>
        <input
          className="fsx-input"
          style={{ flex: 1 }}
          aria-label="Name of a new group"
          placeholder="Or a new group: name, Enter"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              create()
            }
          }}
        />
        <button
          type="button"
          className="fsx-btn"
          disabled={!newName.trim()}
          onClick={() => create()}
        >
          Create and move
        </button>
        <button type="button" className="fsx-btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  )
}

const OP_OPTIONS: [GroupRule['op'], string][] = [
  ['contains', 'contains'],
  ['equals', 'is exactly'],
  ['regex', 'matches regex'],
]

/**
 * Create a group from a rule on sample metadata (or edit a group's rule). Shows how many samples
 * match and which ones move out of other groups before anything changes.
 */
function RuleDialog({ groupId, onClose }: { groupId: string | null; onClose: () => void }) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const setToast = useSetAtom(toastAtom)
  const setGroup = useSetAtom(selectedGroupAtom)
  const group = groupId ? doc.groups[groupId] : undefined
  const samples = useMemo(
    () => doc.sampleOrder.flatMap((id) => (doc.samples[id] ? [doc.samples[id] as SampleDoc] : [])),
    [doc.sampleOrder, doc.samples],
  )
  const fields = useMemo(() => ruleFields(samples), [samples])
  // a tag, else a keyword someone wrote (Condition, Donor), else the sample name: instrument
  // keywords ($… and #…, such as #FLOWRATE on an Attune) are rarely what samples are grouped by
  const [field, setField] = useState(
    group?.rule?.field ??
      fields.find((f) => f.startsWith('tag:')) ??
      fields.find((f) => /^kw:[^$#]/.test(f)) ??
      'name',
  )
  const [op, setOp] = useState<GroupRule['op']>(group?.rule?.op ?? 'contains')
  const [value, setValue] = useState(group?.rule?.value ?? '')
  const [name, setName] = useState<string | null>(null)
  const [perValue, setPerValue] = useState(false)
  const values = useMemo(() => fieldValues(samples, field), [samples, field])
  const rule: GroupRule = { field, op, value }
  const error = perValue ? (values.length ? null : 'No sample has a value here') : ruleError(rule)

  /** Rules to create: one, or one "is exactly" rule per distinct value. */
  const planned = useMemo(() => {
    const rules: { rule: GroupRule; name: string }[] = perValue
      ? values.map((v) => ({ rule: { field, op: 'equals' as const, value: v }, name: v }))
      : [{ rule: { field, op, value }, name: name ?? value.trim() }]
    // A sample matching several rules goes to the first.
    const taken = new Set<string>()
    return rules.map((r) => {
      const existing = groupId
        ? group
        : Object.values(doc.groups).find((g) => g.name.toLowerCase() === r.name.toLowerCase())
      const plan = planRule(doc, r.rule, existing?.id ?? null)
      const matches = plan.matches.filter((s) => !taken.has(s.id))
      for (const s of matches) taken.add(s.id)
      const moves = matches.filter((s) => s.groupId !== existing?.id)
      return { ...r, existing, matches, moves }
    })
  }, [perValue, values, field, op, value, name, groupId, group, doc])
  const moves = planned.flatMap((p) => p.moves)
  const matched = planned.reduce((n, p) => n + p.matches.length, 0)
  const stay = group
    ? samples.filter((s) => s.groupId === group.id && !ruleMatcher(rule)(s)).length
    : 0
  const blankName = !perValue && !groupId && !(name ?? value).trim()

  const apply = () => {
    if (error || blankName) return
    const key = `rule:${Date.now()}`
    const label = groupId ? `Rule for ${group?.name}` : 'New group from rule'
    let first: string | null = null
    const names = Object.values(doc.groups).map((g) => g.name)
    for (const p of planned) {
      let id = p.existing?.id
      if (!id) {
        id = newId()
        const n = uniqueName(p.name, names)
        names.push(n)
        dispatch({ type: 'addGroup', id, name: n }, key, { label })
      }
      first ??= id
      dispatch({ type: 'setGroupOptions', id, rule: p.rule }, key, { label })
      if (p.moves.length) {
        const mv = p.moves.map((s) => s.id)
        // read the store now: the group was added a moment ago, the render-time doc does not know it
        const plan = planTreeMove(useWorkspace.getState().doc, mv, id)
        dispatch({ type: 'moveSamples', sampleIds: mv, groupId: id }, key, { label })
        applyTreeMove(plan, 'keep', (c) => dispatch(c, key), p.name)
      }
    }
    if (first && !groupId) setGroup(first)
    setToast({
      id: Date.now(),
      text: `${planned.length === 1 ? (groupId ? 'Rule saved' : 'Group created') : `${planned.length} groups created`}; ${plural(moves.length, 'sample')} moved · ${formatShortcut('mod+z')} to undo`,
    })
    onClose()
  }

  const shown = moves.slice(0, 8)
  return (
    <Modal
      title={groupId ? `Rule for ${groupLabel(group?.name ?? '')}` : 'New group from a rule'}
      onClose={onClose}
      testId="rule-dialog"
      wide
    >
      <div className="fsx-rule-form">
        <label>
          <span className="fsx-muted">Samples whose</span>
          <select
            className="fsx-select"
            aria-label="Rule field"
            value={field}
            onChange={(e) => setField(e.target.value)}
          >
            {fields.map((f) => (
              <option key={f} value={f}>
                {fieldLabel(f)}
                {f.startsWith('kw:') && fieldLabel(f) !== f.slice(3) ? ` (${f.slice(3)})` : ''}
              </option>
            ))}
          </select>
        </label>
        {!perValue && (
          <>
            <select
              className="fsx-select"
              aria-label="Rule test"
              value={op}
              onChange={(e) => setOp(e.target.value as GroupRule['op'])}
            >
              {OP_OPTIONS.map(([o, l]) => (
                <option key={o} value={o}>
                  {l}
                </option>
              ))}
            </select>
            <input
              className="fsx-input"
              aria-label="Rule value"
              data-autofocus
              list="fsx-rule-values"
              placeholder={op === 'regex' ? 'e.g. ^Stim_' : 'e.g. Stim'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && apply()}
            />
            <datalist id="fsx-rule-values">
              {values.slice(0, 50).map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          </>
        )}
      </div>
      {!groupId && (
        <div className="fsx-rule-form">
          <label>
            <input
              type="checkbox"
              checked={perValue}
              onChange={(e) => setPerValue(e.target.checked)}
            />{' '}
            One group per value
            {values.length > 0 && (
              <span className="fsx-faint">
                {' '}
                ({values.slice(0, 4).join(', ')}
                {values.length > 4 ? ', …' : ''})
              </span>
            )}
          </label>
          {!perValue && (
            <label>
              <span className="fsx-muted">Group name</span>
              <input
                className="fsx-input"
                aria-label="Group name"
                aria-invalid={blankName || undefined}
                placeholder="Name of the new group"
                value={name ?? value}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          )}
        </div>
      )}
      <div className="fsx-rule-preview" role="status" aria-live="polite" data-testid="rule-preview">
        {error ? (
          <span className="fsx-error">{error}</span>
        ) : (
          <>
            <strong>
              {plural(matched, 'sample')} match
              {matched === 1 ? 'es' : ''}
              {perValue ? ` in ${plural(planned.length, 'group')}` : ''}
            </strong>
            {moves.length > 0 ? (
              <>
                {` · ${plural(moves.length, 'sample')} will move (a sample is in one group at a time):`}
                <ul className="fsx-rule-moves" aria-label="Samples that move">
                  {shown.map((s) => (
                    <li key={s.id}>
                      {s.name}{' '}
                      <span className="fsx-faint">
                        from {groupLabel(doc.groups[s.groupId]?.name ?? '')}
                        {perValue
                          ? ` to ${planned.find((p) => p.moves.includes(s))?.name ?? ''}`
                          : ''}
                      </span>
                    </li>
                  ))}
                  {moves.length > shown.length && (
                    <li className="fsx-faint">and {moves.length - shown.length} more</li>
                  )}
                </ul>
              </>
            ) : (
              ' · nothing moves'
            )}
            {stay > 0 && (
              <p className="fsx-faint" style={{ margin: '4px 0 0' }}>
                {plural(stay, 'sample')} already in this group {stay === 1 ? 'does' : 'do'} not
                match and {stay === 1 ? 'stays' : 'stay'}.
              </p>
            )}
            <p className="fsx-faint" style={{ margin: '4px 0 0' }}>
              Files imported later that match go to this group too.
            </p>
          </>
        )}
      </div>
      <div className="fs-modal-actions">
        {group?.rule && (
          <button
            type="button"
            className="fsx-btn"
            title={describeRule(group.rule)}
            onClick={() => {
              dispatch({ type: 'setGroupOptions', id: group.id, rule: null })
              onClose()
            }}
          >
            Remove rule
          </button>
        )}
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={!!error || blankName}
          onClick={apply}
        >
          {groupId
            ? `Save rule${moves.length ? ` and move ${plural(moves.length, 'sample')}` : ''}`
            : `Create ${planned.length > 1 ? `${planned.length} groups` : 'group'}${moves.length ? ` and move ${plural(moves.length, 'sample')}` : ''}`}
        </button>
      </div>
    </Modal>
  )
}
