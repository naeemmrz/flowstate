import logoLarge from '../assets/logo-384.png'
import logoMark from '../assets/logo-mark-128.png'

/**
 * The FlowState app mark (supplied artwork). `size` is the rendered edge length in pixels. Small
 * sizes use a crop without the wordmark (unreadable below ~64 px) at 2x; the full art is for large ones.
 */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <img
      src={size > 64 ? logoLarge : logoMark}
      width={size}
      height={size}
      alt="FlowState"
      className="fs-logo"
      draggable={false}
    />
  )
}
