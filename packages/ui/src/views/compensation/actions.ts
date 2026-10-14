import { newId, useWorkspace } from '@flowstate/state'
import { confirmDelete } from '../../shell/settings'
import { canDeleteComp, deleteFallback } from './groups'

/**
 * Delete an edited, blank, computed or imported matrix in one undoable step; samples using it go
 * back to their acquisition matrix. The acquisition matrix itself cannot be deleted.
 */
export function deleteMatrix(id: string): boolean {
  const { doc, dispatch } = useWorkspace.getState()
  const comp = doc.compensations[id]
  if (!canDeleteComp(comp) || !confirmDelete(`matrix "${comp.name}"`)) return false
  const { fallback, add } = deleteFallback(doc, id, newId)
  dispatch({ type: 'removeCompensation', id, fallback, add })
  return true
}
