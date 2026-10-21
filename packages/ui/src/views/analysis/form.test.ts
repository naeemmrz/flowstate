import { describe, expect, it } from 'vitest'
import {
  defaultOptions,
  estimateSeconds,
  type FormState,
  middleEllipsis,
  optionErrors,
  optionWarnings,
  progressPercent,
  remainingSeconds,
  smoothEta,
  validateForm,
} from './lib'

const form = (over: Partial<FormState> = {}): FormState => ({
  kind: 'kmeans',
  name: 'k-means 1',
  inputs: [{ sampleId: 's1', population: null }],
  params: [
    { param: 'CD3', transform: { type: 'asinh', cofactor: 5 } },
    { param: 'CD4', transform: { type: 'asinh', cofactor: 5 } },
  ],
  allEvents: false,
  maxEvents: 50_000,
  seed: 42,
  options: defaultOptions('kmeans'),
  ...over,
})

describe('option validation', () => {
  it('rejects every out-of-range value the beta found', () => {
    expect(optionErrors('kmeans', { k: 0 }, 20_000, 10).k).toMatch(/at least 2/)
    expect(optionErrors('kmeans', { k: 100_000 }, 20_000, 10).k).toMatch(/At most 2,000/)
    expect(optionErrors('kmeans', { k: 8 }, 20_000, 10)).toEqual({})
    expect(optionErrors('tsne', { perplexity: -5, iterations: 1000 }, 300, 10).perplexity).toMatch(
      /at least 2/,
    )
    expect(optionErrors('tsne', { perplexity: 200, iterations: 1000 }, 300, 10).perplexity).toMatch(
      /At most 99/,
    )
    expect(optionErrors('tsne', { perplexity: 30, iterations: 100 }, 300, 10).iterations).toMatch(
      /at least 250/,
    )
    expect(
      optionErrors('umap', { n_neighbors: 0, min_dist: 0.1 }, 1000, 10).n_neighbors,
    ).toBeTruthy()
    expect(optionErrors('umap', { n_neighbors: 15, min_dist: 2 }, 1000, 10).min_dist).toBeTruthy()
    expect(optionErrors('umap', { n_neighbors: 15, min_dist: 0.1 }, 1000, 10)).toEqual({})
    expect(
      optionErrors('flowsom', { xdim: 3, ydim: 3, rlen: 10, metaclusters: 20 }, 1000, 10)
        .metaclusters,
    ).toMatch(/At most 9/)
    expect(
      optionErrors('flowsom', { xdim: 10, ydim: 10, rlen: 10, metaclusters: 0 }, 1000, 10)
        .metaclusters,
    ).toBeTruthy()
    expect(optionErrors('phenograph', { k: 200, resolution: -1 }, 150, 10)).toMatchObject({
      k: expect.stringMatching(/At most 149/),
      resolution: expect.stringMatching(/at least 0.05/),
    })
    expect(optionErrors('phenograph', { k: 30, resolution: 100 }, 1000, 5).resolution).toMatch(
      /at most 10/,
    )
    expect(optionErrors('phenograph', { k: 30, resolution: 1e-9 }, 1000, 5).resolution).toBeTruthy()
    expect(optionWarnings('phenograph', { resolution: 7 }).resolution).toMatch(/Very high/)
    expect(optionWarnings('phenograph', { resolution: 0.07 }).resolution).toMatch(/Very low/)
    expect(optionWarnings('phenograph', { resolution: 1 })).toEqual({})
    expect(optionErrors('pca', { components: 9 }, 1000, 5).components).toMatch(/At most 5/)
    expect(optionErrors('kmeans', { k: 2.5 }, 1000, 5).k).toMatch(/whole number/)
    expect(optionErrors('kmeans', { k: undefined }, 1000, 5).k).toMatch(/required/)
    // epochs may be left empty (automatic)
    expect(optionErrors('umap', { n_neighbors: 15, min_dist: 0.1 }, 1000, 5)).toEqual({})
  })
  it('blocks Run with the field label and duplicate names', () => {
    expect(validateForm(form({ options: { k: 0 } }), { n: 20_000 })[0]).toMatch(/^Clusters \(k\):/)
    expect(validateForm(form(), { n: 20_000, takenNames: ['k-means 1'] })[0]).toMatch(
      /already used/,
    )
    expect(validateForm(form(), { n: 20_000, takenNames: ['other'] })).toEqual([])
    expect(validateForm(form({ name: 'FSC-A' }), { paramNames: ['FSC-A'] })[0]).toMatch(
      /name of a parameter/,
    )
    // a run's cluster column carries the run's name: the run clash is the one reported
    expect(
      validateForm(form({ name: 'SOM' }), {
        runNames: ['SOM'],
        paramNames: ['SOM'],
        takenNames: ['SOM'],
      }),
    ).toContain('The name “SOM” is already used by a run; choose another.')
  })
})

describe('estimates', () => {
  it('match the measured runtimes within the shown range', () => {
    const within = (r: [number, number], s: number) => r[0] <= s && s <= r[1]
    expect(within(estimateSeconds('umap', 20_000, 15), 25)).toBe(true)
    expect(within(estimateSeconds('umap', 50_000, 15), 72)).toBe(true)
    expect(within(estimateSeconds('umap', 300_000, 15), 455)).toBe(true)
    expect(within(estimateSeconds('tsne', 20_000, 15), 102)).toBe(true)
    expect(within(estimateSeconds('flowsom', 200_000, 15), 8.4)).toBe(true)
    expect(within(estimateSeconds('kmeans', 200_000, 15), 18)).toBe(true)
    expect(within(estimateSeconds('phenograph', 30_000, 15), 4.7)).toBe(true)
    expect(within(estimateSeconds('pca', 100_000, 15), 0.4)).toBe(true)
  })
  it('extrapolates the remaining time from progress', () => {
    expect(remainingSeconds(0, 5000)).toBeNull()
    expect(remainingSeconds(0.25, 10_000)).toBeCloseTo(30)
    // no estimate before 10% and 2 s
    expect(remainingSeconds(0.05, 10_000)).toBeNull()
    expect(remainingSeconds(0.5, 1500)).toBeNull()
  })
  it('smooths the estimate and never shows 100% while running', () => {
    const a = smoothEta(null, 100, 0)
    expect(a?.s).toBe(100)
    // a raw jump to 10 s one second later moves only part of the way
    const b = smoothEta(a, 10, 1000)
    expect(b?.s).toBeGreaterThan(70)
    expect(b?.s).toBeLessThan(99)
    expect(smoothEta(b, null, 2000)).toBeNull()
    expect(progressPercent(0.9996)).toBe(99)
    expect(progressPercent(0.257)).toBe(25.7)
  })
})

describe('names', () => {
  it('keeps the distinguishing end of long sample names', () => {
    const a = middleEllipsis('panel_donor1_stimulated_2024-03-01.fcs', 24)
    expect(a.length).toBe(24)
    expect(a.endsWith('03-01.fcs')).toBe(true)
    expect(middleEllipsis('short.fcs', 24)).toBe('short.fcs')
  })
})
