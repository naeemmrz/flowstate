import { useSettings } from '../../shell/settings'
import { signParts } from './lib'

/** A population name with its + and − signs raised (Settings > "Raised + and − in names"). */
export function SignedName({ name }: { name: string }) {
  const on = useSettings((s) => s.superscriptSigns)
  if (!on) return <>{name}</>
  return (
    <>
      {signParts(name).map((p, i) =>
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
  const parts = signParts(text)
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
