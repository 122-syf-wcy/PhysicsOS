// The product's mascot is a set of illustration files. This film uses no existing picture assets: a full-figure seat shows
// the product mark instead (so the layout around it holds), an avatar seat stays empty.
import { PhysicsOSMark } from './PhysicsOSMark.tsx'
export type MascotPose = 'wave' | 'think' | 'search'
export interface MascotProps {
  readonly pose?: MascotPose
  readonly size?: number
  readonly variant?: 'figure' | 'avatar'
  readonly float?: boolean
  readonly className?: string | undefined
  readonly alt?: string | undefined
}
export const MASCOT_ASPECT: Readonly<Record<MascotPose, number>> = { wave: 776 / 976, think: 678 / 950, search: 752 / 854 }
export function Mascot({ pose = 'wave', size = 120, variant = 'figure', className }: MascotProps) {
  if (variant === 'avatar') return null
  const width = Math.round(size * MASCOT_ASPECT[pose])
  return (
    <span className={className} data-film-mascot={pose} aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width, height: size, flex: 'none' }}>
      <PhysicsOSMark size={Math.round(size * 0.72)} />
    </span>
  )
}
