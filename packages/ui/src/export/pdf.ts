import {
  binaryString,
  EMBED_FAMILY,
  type FontKind,
  fontFile,
  loadFont,
  svgFonts,
  withEmbeddedFamilies,
} from './fonts'
import type { RenderedPage } from './render'
import { unicodeSuperscripts } from './svgText'

/** Mount an SVG string off-screen: svg2pdf measures text and styles through the live DOM. */
function mount(svg: string): { el: SVGSVGElement; dispose: () => void } {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-100000px;top:0;width:0;height:0;overflow:hidden'
  host.innerHTML = svg
  document.body.appendChild(host)
  const el = host.querySelector('svg')
  if (!el) throw new Error('Could not parse the page SVG')
  return { el, dispose: () => host.remove() }
}

/** Document properties written to the PDF. */
export interface PdfMeta {
  title?: string
  author?: string
  subject?: string
}

/** One PDF page per rendered page, in points. jsPDF and svg2pdf load on first use. */
export async function pagesToPdf(
  pages: RenderedPage[],
  onProgress?: (done: number) => void,
  meta: PdfMeta = {},
): Promise<Blob> {
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import('jspdf'), import('svg2pdf.js')])
  const first = pages[0]
  if (!first) throw new Error('Nothing to export')
  const orient = (p: RenderedPage) => (p.width >= p.height ? 'landscape' : 'portrait')
  const pdf = new jsPDF({
    unit: 'pt',
    format: [first.width, first.height],
    orientation: orient(first),
    compress: true,
    // Unused standard fonts would otherwise be listed (unembedded) in every page's resources.
    putOnlyUsedFonts: true,
  })
  pdf.setProperties({
    title: meta.title ?? '',
    author: meta.author ?? '',
    subject: meta.subject ?? '',
    creator: 'FlowState',
  })
  // Embedded TrueType fonts (jsPDF writes a subset with a ToUnicode map, so text stays text).
  const kinds = new Set<FontKind>()
  for (const p of pages) for (const k of svgFonts(p.svg).kinds) kinds.add(k)
  let embedded = true
  try {
    for (const kind of kinds) {
      for (const bold of [false, true]) {
        const file = fontFile(kind, bold)
        pdf.addFileToVFS(file, binaryString(await loadFont(kind, bold)))
        pdf.addFont(file, EMBED_FAMILY[kind], bold ? 'bold' : 'normal')
      }
    }
  } catch {
    // Fonts unavailable: the standard PDF fonts are referenced instead.
    embedded = false
  }
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i] as RenderedPage
    if (i > 0) pdf.addPage([p.width, p.height], orient(p))
    const { el, dispose } = mount(
      embedded ? withEmbeddedFamilies(unicodeSuperscripts(p.svg)) : p.svg,
    )
    try {
      await svg2pdf(el, pdf, { x: 0, y: 0, width: p.width, height: p.height })
    } finally {
      dispose()
    }
    onProgress?.(i + 1)
  }
  return pdf.output('blob')
}
