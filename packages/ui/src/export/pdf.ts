import { zlibSync } from 'fflate'
import {
  binaryString,
  EMBED_FAMILY,
  type FontKind,
  fontFile,
  loadFont,
  svgFonts,
  withEmbeddedFamilies,
} from './fonts'
import { dropRaw, RAW_HREF, takeRaw } from './raster'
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

/** A 1x1 PNG of its own colour, so svg2pdf sees each raster layer as a distinct image to replace. */
function placeholder(n: number): string {
  const c = document.createElement('canvas')
  c.width = c.height = 1
  const ctx = c.getContext('2d')
  if (ctx) {
    ctx.fillStyle = `rgb(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255})`
    ctx.fillRect(0, 0, 1, 1)
  }
  return c.toDataURL('image/png')
}

/**
 * jsPDF's own RGBA path writes the pixels uncompressed (and its PNG path decodes and filters in
 * script, slowly): split colour and alpha and deflate each, like a PNG stream without predictor.
 */
function deflatedRgba(
  img: { data: ArrayLike<number>; width: number; height: number },
  index: number,
  alias: string,
) {
  const px = img.data
  const n = img.width * img.height
  const rgb = new Uint8Array(n * 3)
  const alpha = new Uint8Array(n)
  for (let i = 0, o = 0; i < n; i++) {
    rgb[o++] = px[4 * i] as number
    rgb[o++] = px[4 * i + 1] as number
    rgb[o++] = px[4 * i + 2] as number
    alpha[i] = px[4 * i + 3] as number
  }
  return {
    alias,
    index,
    data: binaryString(zlibSync(rgb, { level: 4 })),
    sMask: binaryString(zlibSync(alpha, { level: 4 })),
    filter: 'FlateDecode',
    predictor: 1,
    decodeParameters: `/Predictor 1 /Colors 3 /BitsPerComponent 8 /Columns ${img.width}`,
    colorSpace: 'DeviceRGB',
    bitsPerComponent: 8,
    sMaskBitsPerComponent: 8,
    width: img.width,
    height: img.height,
  }
}

/** Pages are added one at a time (the raster layers of a page are freed once it is in the file). */
export interface PdfBuilder {
  add(page: RenderedPage): Promise<void>
  finish(): Blob
}

/**
 * Start a PDF. Raster layers that a page holds as pixels (`fsraw:` hrefs) go in as raw RGBA, which
 * jsPDF deflates directly; PNG data URLs would be decoded in script first, the slow part of a PDF.
 */
export async function createPdf(meta: PdfMeta = {}): Promise<PdfBuilder> {
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import('jspdf'), import('svg2pdf.js')])
  let pdf: InstanceType<typeof jsPDF> | null = null
  const orient = (p: RenderedPage) => (p.width >= p.height ? 'landscape' : 'portrait')
  const have = new Set<FontKind>()
  let embedded = true
  let layers = 0
  const addImage = (doc: InstanceType<typeof jsPDF>, swap: Map<string, string>) => {
    const raw = doc as unknown as { addImage: (...a: unknown[]) => unknown }
    const orig = raw.addImage.bind(doc)
    raw.addImage = (...a: unknown[]) => {
      const href = typeof a[0] === 'string' ? swap.get(a[0]) : undefined
      const px = href ? takeRaw(href) : null
      // svg2pdf places the placeholder as a 1x1 image and scales it to the box with the transform.
      // Each layer gets its own alias: jsPDF would otherwise name it by a hash of only the first
      // half of its bytes, and two plots whose top halves are blank (sparse populations sit low)
      // would share one image, so a figure could show one sample's events in another's plot.
      return px
        ? orig(
            { data: px.data, width: px.width, height: px.height },
            'RGBA',
            a[2],
            a[3],
            a[4],
            a[5],
            `fs-${href}`,
          )
        : orig(...a)
    }
    return () => {
      raw.addImage = orig
    }
  }
  return {
    async add(p) {
      if (!pdf) {
        pdf = new jsPDF({
          unit: 'pt',
          format: [p.width, p.height],
          orientation: orient(p),
          compress: true,
          // Unused standard fonts would otherwise be listed (unembedded) in every page's resources.
          putOnlyUsedFonts: true,
        })
        ;(pdf as unknown as { processRGBA: typeof deflatedRgba }).processRGBA = deflatedRgba
        pdf.setProperties({
          title: meta.title ?? '',
          author: meta.author ?? '',
          subject: meta.subject ?? '',
          creator: 'FlowState',
        })
      } else pdf.addPage([p.width, p.height], orient(p))
      // Embedded TrueType fonts (jsPDF writes a subset with a ToUnicode map, so text stays text).
      if (embedded)
        try {
          for (const kind of svgFonts(p.svg).kinds) {
            if (have.has(kind)) continue
            for (const bold of [false, true]) {
              const file = fontFile(kind, bold)
              pdf.addFileToVFS(file, binaryString(await loadFont(kind, bold)))
              pdf.addFont(file, EMBED_FAMILY[kind], bold ? 'bold' : 'normal')
            }
            have.add(kind)
          }
        } catch {
          // Fonts unavailable: the standard PDF fonts are referenced instead.
          embedded = false
        }
      const swap = new Map<string, string>()
      let svg = embedded ? withEmbeddedFamilies(unicodeSuperscripts(p.svg)) : p.svg
      svg = svg.replace(RAW_HREF, (_, href: string) => {
        const ph = placeholder(++layers)
        swap.set(ph, href)
        return `xlink:href="${ph}"`
      })
      const restore = addImage(pdf, swap)
      const { el, dispose } = mount(svg)
      try {
        await svg2pdf(el, pdf, { x: 0, y: 0, width: p.width, height: p.height })
      } finally {
        dispose()
        restore()
        for (const href of swap.values()) dropRaw(href)
      }
    },
    finish() {
      if (!pdf) throw new Error('Nothing to export')
      return pdf.output('blob')
    },
  }
}

/** One PDF page per rendered page, in points. jsPDF and svg2pdf load on first use. */
export async function pagesToPdf(
  pages: RenderedPage[],
  onProgress?: (done: number) => void,
  meta: PdfMeta = {},
): Promise<Blob> {
  if (pages.length === 0) throw new Error('Nothing to export')
  const b = await createPdf(meta)
  for (const [i, p] of pages.entries()) {
    await b.add(p)
    onProgress?.(i + 1)
  }
  return b.finish()
}
