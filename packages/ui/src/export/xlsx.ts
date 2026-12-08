/**
 * A minimal Office Open XML (.xlsx) writer: one sheet per table, a frozen header row, numbers as
 * numeric cells with a number format, text as inline strings, notes on cells as comments. Zipped
 * with fflate; no shared strings, formulas or themes.
 */
import type { GateDoc, TableDoc } from '@flowstate/state'
import { strToU8, zipSync } from 'fflate'
import {
  asciiText,
  type ExportOptions,
  exportOptions,
  fileHeaders,
  formatStat,
  isMetaColumn,
  isMissingColumn,
  multiGroup,
  type ParamLabels,
  type TableRow,
} from '../views/tables/compute'

export interface XlsxCell {
  /** A number goes in as a number, text as text; null leaves the cell empty. */
  v: number | string | null
  /** Excel number format code, e.g. "0.00" (numbers only). */
  fmt?: string
  /** Cell comment (a note shown on hover). */
  comment?: string
}

export interface XlsxSheet {
  name: string
  header: string[]
  rows: XlsxCell[][]
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT = 'application/vnd.openxmlformats-officedocument'
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

// biome-ignore lint/suspicious/noControlCharactersInRegex: characters XML 1.0 cannot carry
const BAD_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g
const esc = (s: string) =>
  s
    .replace(BAD_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

/** Column letters: 0 -> A, 25 -> Z, 26 -> AA. */
export function colName(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

/** Sheet names: no []:*?/\, at most 31 characters, unique (case-insensitive), never empty. */
export function sheetNames(names: string[]): string[] {
  const used = new Set<string>()
  return names.map((n) => {
    const base =
      n
        .replace(/[[\]:*?/\\]/g, '_')
        .replace(/^'+|'+$/g, '')
        .trim()
        .slice(0, 31) || 'Sheet'
    let s = base
    for (let k = 2; used.has(s.toLowerCase()); k++)
      s = `${base.slice(0, 31 - `(${k})`.length)}(${k})`
    used.add(s.toLowerCase())
    return s
  })
}

const width = (c: XlsxCell | string) => {
  const t = typeof c === 'string' ? c : c.v === null ? '' : String(c.v)
  return Math.min(60, Math.max(8, t.length + 2))
}

function sheetXml(
  s: XlsxSheet,
  xf: (fmt: string | undefined) => number,
  comments: boolean,
): string {
  const cols = s.header.map((h, i) =>
    Math.max(width(h), ...s.rows.map((r) => (r[i] ? width(r[i] as XlsxCell) : 8))),
  )
  const text = (ref: string, t: string, style: number) =>
    `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${esc(t)}</t></is></c>`
  const rows = [
    `<row r="1">${s.header.map((h, i) => text(`${colName(i)}1`, h, 1)).join('')}</row>`,
    ...s.rows.map((r, ri) => {
      const n = ri + 2
      const cells = r.map((c, i) => {
        const ref = `${colName(i)}${n}`
        if (typeof c.v === 'number' && Number.isFinite(c.v))
          return `<c r="${ref}" s="${xf(c.fmt)}"><v>${c.v}</v></c>`
        if (typeof c.v === 'string' && c.v !== '') return text(ref, c.v, 0)
        return ''
      })
      return `<row r="${n}">${cells.join('')}</row>`
    }),
  ]
  return (
    `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${REL}">` +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    `<cols>${cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    (comments ? '<legacyDrawing r:id="rId2"/>' : '') +
    '</worksheet>'
  )
}

function commentsXml(notes: { ref: string; text: string }[]): string {
  return (
    `${HEAD}<comments xmlns="${MAIN}"><authors><author>FlowState</author></authors><commentList>` +
    notes
      .map(
        (n) =>
          `<comment ref="${n.ref}" authorId="0"><text><r><t xml:space="preserve">${esc(n.text)}</t></r></text></comment>`,
      )
      .join('') +
    '</commentList></comments>'
  )
}

/** The VML Excel needs to show comments (one hidden note box per comment). */
function vmlXml(notes: { row: number; col: number }[], sheet: number): string {
  const shapes = notes
    .map(
      (n, i) =>
        `<v:shape id="_x0000_s${sheet * 1024 + i + 1}" type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:144pt;height:48pt;z-index:${i + 1};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto">` +
        '<v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/>' +
        '<v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox>' +
        `<x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:AutoFill>False</x:AutoFill><x:Row>${n.row}</x:Row><x:Column>${n.col}</x:Column></x:ClientData></v:shape>`,
    )
    .join('')
  return (
    '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">' +
    `<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${sheet}"/></o:shapelayout>` +
    '<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>' +
    `${shapes}</xml>`
  )
}

/** The workbook's files (zip entries) for these sheets. */
export function xlsxFiles(sheets: XlsxSheet[]): Record<string, Uint8Array> {
  const names = sheetNames(sheets.map((s) => s.name))
  const fmts: string[] = []
  // style 0: default, 1: bold header, 2+: one per number format
  const xf = (fmt: string | undefined) => {
    if (!fmt) return 0
    let i = fmts.indexOf(fmt)
    if (i < 0) i = fmts.push(fmt) - 1
    return i + 2
  }
  const files: Record<string, string> = {}
  const overrides: string[] = []
  const sheetRels: string[] = []
  sheets.forEach((s, k) => {
    const n = k + 1
    const notes = s.rows.flatMap((r, ri) =>
      r.flatMap((c, ci) =>
        c.comment
          ? [{ ref: `${colName(ci)}${ri + 2}`, text: c.comment, row: ri + 1, col: ci }]
          : [],
      ),
    )
    files[`xl/worksheets/sheet${n}.xml`] = sheetXml(s, xf, notes.length > 0)
    overrides.push(
      `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${CT}.spreadsheetml.worksheet+xml"/>`,
    )
    sheetRels.push(
      `<Relationship Id="rId${n}" Type="${REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`,
    )
    if (notes.length > 0) {
      files[`xl/comments${n}.xml`] = commentsXml(notes)
      files[`xl/drawings/vmlDrawing${n}.vml`] = vmlXml(notes, n)
      files[`xl/worksheets/_rels/sheet${n}.xml.rels`] =
        `${HEAD}<Relationships xmlns="${PKG}">` +
        `<Relationship Id="rId1" Type="${REL}/comments" Target="../comments${n}.xml"/>` +
        `<Relationship Id="rId2" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing${n}.vml"/>` +
        '</Relationships>'
      overrides.push(
        `<Override PartName="/xl/comments${n}.xml" ContentType="${CT}.spreadsheetml.comments+xml"/>`,
      )
    }
  })
  const numFmts = fmts.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`)
  const xfs = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    ...fmts.map(
      (_, i) =>
        `<xf numFmtId="${164 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`,
    ),
  ]
  files['xl/styles.xml'] =
    `${HEAD}<styleSheet xmlns="${MAIN}">` +
    (numFmts.length ? `<numFmts count="${numFmts.length}">${numFmts.join('')}</numFmts>` : '') +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>'
  files['xl/workbook.xml'] =
    `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>` +
    names
      .map((nm, k) => `<sheet name="${esc(nm)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`)
      .join('') +
    '</sheets></workbook>'
  files['xl/_rels/workbook.xml.rels'] =
    `${HEAD}<Relationships xmlns="${PKG}">${sheetRels.join('')}` +
    `<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`
  files['_rels/.rels'] =
    `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  files['[Content_Types].xml'] =
    `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Default Extension="vml" ContentType="${CT}.vmlDrawing"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="${CT}.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="${CT}.spreadsheetml.styles+xml"/>` +
    `${overrides.join('')}</Types>`
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))
}

/** A zipped .xlsx workbook. */
export function xlsxWorkbook(sheets: XlsxSheet[]): Uint8Array {
  return zipSync(xlsxFiles(sheets), { level: 6 })
}

/** Excel format showing `places` decimals ("0", "0.00"…). */
const fixed = (places: number) => (places > 0 ? `0.${'0'.repeat(places)}` : '0')

/**
 * A table as a sheet: the CSV's header and rows, numbers as numbers. Decimals fixed: the value
 * rounded to that many places; Auto: the full-precision value, shown with the decimals of the
 * screen. Cells with no value are empty, with the reason as a comment where there is one.
 */
export function tableSheet(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
  o: ExportOptions = exportOptions(table),
): XlsxSheet {
  const grouped = multiGroup(rows)
  const txt = (s: string) => (o.ascii ? asciiText(s) : s)
  const header = [
    'Sample',
    ...(grouped ? ['Group'] : []),
    ...fileHeaders(table.columns, gates, pl, o),
  ]
  const d = o.decimals
  const body = rows.map((r) => [
    { v: txt(r.sample.name) } as XlsxCell,
    ...(grouped ? [{ v: txt(r.group ?? '') }] : []),
    ...table.columns.map((c, i): XlsxCell => {
      const v = r.cells[i] ?? null
      const absent = r.absent?.[i]
      if (absent) return { v: null, comment: absent }
      if (isMissingColumn(c, gates) && !r.group)
        return { v: null, comment: 'Missing population: its gate was deleted' }
      if (isMetaColumn(c) || typeof v === 'string') return { v: v === null ? null : txt(String(v)) }
      if (v === null || !Number.isFinite(v)) {
        const why = r.missing?.find((m) => m.columnId === c.id)?.reason
        return why ? { v: null, comment: why } : { v: null }
      }
      if (c.stat === 'count') return { v: Math.round(v), fmt: '#,##0' }
      if (d !== null && d !== undefined) {
        const p = Math.max(0, Math.min(6, Math.round(d)))
        return { v: Number(v.toFixed(p)), fmt: fixed(p) }
      }
      // full precision (15 significant digits: the rest is float noise), on-screen decimals
      const shown = formatStat(v, c.stat)
      const places = /e/i.test(shown) ? null : (shown.split('.')[1]?.length ?? 0)
      return {
        v: v === 0 ? 0 : Number(v.toPrecision(15)),
        ...(places === null ? {} : { fmt: fixed(places) }),
      }
    }),
  ])
  return { name: table.name.trim() || 'Table', header, rows: body }
}
