/**
 * Okabe-Ito (colour-blind safe), in the published order: black, orange, sky blue, bluish green,
 * yellow, blue, vermillion, reddish purple.
 */
export const OKABE = [
  '#000000',
  '#E69F00',
  '#56B4E9',
  '#009E73',
  '#F0E442',
  '#0072B2',
  '#D55E00',
  '#CC79A7',
] as const

/**
 * Overlay series colours, in order: Okabe-Ito, then Paul Tol's muted and vibrant sets (dark and
 * mid tones that stay apart on white), 24 in all.
 */
export const SERIES_COLORS = [
  ...OKABE,
  '#332288',
  '#88CCEE',
  '#44AA99',
  '#117733',
  '#999933',
  '#DDCC77',
  '#CC6677',
  '#882255',
  '#AA4499',
  '#004488',
  '#EE7733',
  '#009988',
  '#EE3377',
  '#997700',
  '#6699CC',
  '#555555',
] as const

/** Most series an overlay holds. */
export const MAX_SERIES = SERIES_COLORS.length
