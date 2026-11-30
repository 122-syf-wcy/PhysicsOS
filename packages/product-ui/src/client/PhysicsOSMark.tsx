import type { IconProps } from '@physicsos/ui-kit'

/** PhysicsOS orbital-lens mark, generated as a transparent raster brand asset. */
export function PhysicsOSMark({ size = 24, className }: IconProps) {
  return (
    <img
      src="/physicsos/brand/physicsos-mark-128.png"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      className={className}
    />
  )
}
