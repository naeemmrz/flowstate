import { registerProjectExtra } from '@flowstate/state'
import { mergeProjectPresets, projectPresets, usePresets } from '../views/gating/presets'

/** Gating presets used in a project are saved inside it and merged into the library when it is opened. */
registerProjectExtra({
  key: 'gatingPresets',
  write: (doc) => {
    const list = projectPresets(doc)
    return list.length > 0 ? list : undefined
  },
  read: (value, doc) => {
    const { presets, added } = mergeProjectPresets(usePresets.getState().presets, value, doc.name)
    if (added > 0) usePresets.setState({ presets })
  },
})
