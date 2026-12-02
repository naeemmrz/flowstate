import { nameSigns, shortenSigned } from '@flowstate/plot-engine'
import { useLayoutEffect, useRef, useState } from 'react'
import { useSettings } from '../../shell/settings'
import { signParts } from './lib'

let measurer: CanvasRenderingContext2D | null | undefined
/** Width of `text` in `font` (a computed style's font shorthand), in px. */
function textWidth(font: string, text: string): number {
  if (measurer === undefined)
    measurer =
      typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (!measurer) return text.length * 7
  measurer.font = font
  return measurer.measureText(text).width
}

/** Width of a name as shown: with `raised` on, its signs are drawn at 75% (the raised size). */
function nameWidth(font: string, name: string, raised: boolean): number {
  if (!raised) return textWidth(font, name)
  let plain = ''
  let signs = ''
  let last = 0
  for (const { at, sign } of nameSigns(name)) {
    plain += name.slice(last, at)
    signs += sign
    last = at + sign.length
  }
  plain += name.slice(last)
  return textWidth(font, plain) + (signs ? 0.75 * textWidth(font, signs) : 0)
}

/**
 * A population name on one line in a box of fixed width (a flex item that fills its row): when
 * the name is wider than the box it is shortened in the middle to fit (measured, so the row's own
 * ellipsis never cuts it a second time), keeping its + and − signs, with the signs raised.
 * The parent gives the full name as the tooltip.
 */
export function FitName({
  name,
  className,
  tip,
}: {
  name: string
  className: string
  /** Tooltip (data-tip) shown for the full name; set when the name may be shortened. */
  tip?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const raised = useSettings((s) => s.superscriptSigns)
  const [shown, setShown] = useState(name)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let live = true
    const measure = () => {
      if (!live) return
      const avail = el.clientWidth
      if (avail <= 0) return
      const font = getComputedStyle(el).font
      setShown(shortenSigned(name, (s) => nameWidth(font, s, raised) <= avail, 6))
    }
    measure()
    // a web font that loads later measures wider than the fallback
    document.fonts?.ready.then(measure)
    if (typeof ResizeObserver === 'undefined')
      return () => {
        live = false
      }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => {
      live = false
      ro.disconnect()
    }
  }, [name, raised])
  const short = shown !== name
  return (
    <span
      ref={ref}
      className={className}
      data-tip={short ? tip : undefined}
      style={short ? { textOverflow: 'clip' } : undefined}
    >
      <SignedName name={shown} />
    </span>
  )
}

/**
 * Raised parts of a name: a mixed run such as the "+-" of FlowJo's NOT names ("IL2+-") raises
 * only the marker's own sign; the trailing operator stays on the line as typed.
 */
export function nameParts(name: string): { text: string; sup: boolean }[] {
  return signParts(name).flatMap((p) => {
    if (!p.sup || p.text.length < 2) return [p]
    const first = p.text[0] as string
    if ([...p.text].every((c) => c === first)) return [p]
    return [
      { text: first, sup: true },
      { text: p.text.slice(1).replaceAll('−', '-'), sup: false },
    ]
  })
}

/** A population name with its + and − signs raised (Settings > "Raised + and − in names"). */
export function SignedName({ name }: { name: string }) {
  const on = useSettings((s) => s.superscriptSigns)
  if (!on) return <>{name}</>
  return (
    <>
      {nameParts(name).map((p, i) =>
        p.sup ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one string, never reordered
          <sup key={i} className="fs-g-sign">
            {p.text}
          </sup>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one string, never reordered
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  )
}

/** The same for SVG text (plot labels): raised parts are smaller tspans shifted up. */
export function SignedSvg({ text }: { text: string }) {
  const on = useSettings((s) => s.superscriptSigns)
  if (!on) return <>{text}</>
  const parts = nameParts(text)
  if (!parts.some((p) => p.sup)) return <>{text}</>
  return (
    <>
      {parts.map((p, i) =>
        p.sup ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one string, never reordered
          <tspan key={i} dy="-0.35em" fontSize="75%">
            {p.text}
          </tspan>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one string, never reordered
          <tspan key={i} dy={i > 0 && parts[i - 1]?.sup ? '0.35em' : undefined}>
            {p.text}
          </tspan>
        ),
      )}
    </>
  )
}
