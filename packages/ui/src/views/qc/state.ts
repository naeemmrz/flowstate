import type { Dim } from '@flowstate/schemas'
import { atom } from 'jotai'
import { DEFAULT_QC_FORM, type QcForm } from './qcLib'

export type QcTab = 'qc' | 'cytof'
export type CytofSection = 'bead' | 'debarcode' | 'gauss'

/** `null` = follow the selected sample (CyTOF tab when it looks like mass cytometry). */
export const qcTabAtom = atom<QcTab | null>(null)
export const cytofSectionAtom = atom<CytofSection>('bead')
export const qcFormAtom = atom<QcForm>(DEFAULT_QC_FORM)

export interface BeadForm {
  channels: string
  window: number
  removeBeads: boolean
  removeDoublets: boolean
}
export const beadFormAtom = atom<BeadForm>({
  channels: 'Ce140, Eu151, Eu153, Ho165, Lu175',
  window: 500,
  removeBeads: true,
  removeDoublets: true,
})

export interface DebarcodeForm {
  mode: 'choose' | 'csv'
  n: number
  m: number
  csv: string
  channels: string[]
  cofactor: number
  autoSep: boolean
  sep: number
  autoMahal: boolean
  mahal: number
}
export const debarcodeFormAtom = atom<DebarcodeForm>({
  mode: 'choose',
  n: 6,
  m: 3,
  csv: '',
  channels: [],
  cofactor: 5,
  autoSep: true,
  sep: 0.3,
  autoMahal: true,
  mahal: 30,
})

export interface GaussForm {
  auto: boolean
  nMad: number
  manual: Record<'event_length' | 'center' | 'offset' | 'width' | 'residual', [string, string]>
}
export const gaussFormAtom = atom<GaussForm>({
  auto: true,
  nMad: 4,
  manual: {
    event_length: ['10', '75'],
    center: ['10', '75'],
    offset: ['', ''],
    width: ['', ''],
    residual: ['', ''],
  },
})

export type { Dim }
