import logoSmall from '../assets/logo-128.png'
import logoLarge from '../assets/logo-384.png'

/** The FlowState app mark (supplied artwork). `size` is the rendered edge length in pixels. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <img
      src={size > 64 ? logoLarge : logoSmall}
      width={size}
      height={size}
      alt="FlowState"
      className="fs-logo"
      draggable={false}
    />
  )
}
