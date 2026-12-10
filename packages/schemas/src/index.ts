/**
 * zod schemas mirroring the Rust serde structs in `crates/core`. A unit test asserts the
 * JSON Schema exported from Rust (schemars) matches these, so the document model cannot
 * drift between languages.
 */
import { z } from 'zod'

export const ParamSummary = z.object({
  index: z.number().int().positive(),
  name: z.string(),
  stain: z.string().nullable(),
  range: z.string().nullable(),
  bits: z.string().nullable(),
  amplification: z.string().nullable(),
})
export type ParamSummary = z.infer<typeof ParamSummary>

export const FcsSummary = z.object({
  version: z.string(),
  n_params: z.number().int().nonnegative(),
  n_events: z.number().int().nonnegative(),
  datatype: z.string().nullable(),
  byteord: z.string().nullable(),
  cytometer: z.string().nullable(),
  parameters: z.array(ParamSummary),
  n_keywords: z.number().int().nonnegative(),
})
export type FcsSummary = z.infer<typeof FcsSummary>

/** UUIDv7 string: time-ordered, CRDT-ready. */
export const Id = z.uuid()
export type Id = z.infer<typeof Id>

export * from './engine'
