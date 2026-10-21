import { newId, useWorkspace } from '@flowstate/state'
import { confirmDelete } from '../../shell/settings'
import { canDeleteComp, deleteFallback } from './groups'

/**
 * Delete an edited, blank, computed or imported matrix in one undoable step; samples using it go
 * back to their acquisition matrix. The acquisition matrix itself cannot be deleted.
 */
export async function deleteMatrix(id: string): Promise<boolean> {
  const comp = useWorkspace.getState().doc.compensations[id]
  if (!canDeleteComp(comp) || !(await confirmDelete(`matrix "${comp.name}"`))) return false
  const { doc, dispatch } = useWorkspace.getState()
  if (!doc.compensations[id]) return false
  const { fallback, add } = deleteFallback(doc, id, newId)
  dispatch({ type: 'removeCompensation', id, fallback, add })
  return true
}
