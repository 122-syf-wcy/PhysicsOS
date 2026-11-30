/**
 * Experiment artwork: one hand-drawn scene per template.
 *
 * Each piece is a miniature of the REAL experiment — the incline art is a wedge
 * with a resting block and its force pair, the spectrometer art is a selector
 * feeding a half-circle into a detector — not an abstract logo. All pieces share
 * one 120x68 stage, one stroke grammar (2.2px primary path, 1.6px secondary
 * structure, dashed guides, filled particles) and paint in `currentColor`, so
 * the card that hosts them sets the subject colour and the artwork follows.
 *
 * The host paints the tinted backdrop (see `.art` in ExperimentPicker.module.css);
 * the SVG itself stays transparent so one composition works at every card size.
 */

import { useState, type ReactElement } from 'react'

/* ------------------------------------------------------------------ helpers -- */

interface ArrowProps {
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
  readonly width?: number
  readonly opacity?: number
  readonly head?: number
}

/** A stroked shaft with a filled tip; the shaft stops short so the tip stays sharp. */
const Arrow = ({ x1, y1, x2, y2, width = 2.2, opacity = 1, head = 5 }: ArrowProps) => {
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const bx = x2 - ux * head
  const by = y2 - uy * head
  const px = -uy * head * 0.42
  const py = ux * head * 0.42
  return (
    <g opacity={opacity}>
      <line
        x1={x1}
        y1={y1}
        x2={x2 - ux * head * 0.6}
        y2={y2 - uy * head * 0.6}
        stroke="currentColor"
        strokeWidth={width}
        strokeLinecap="round"
      />
      <path
        d={`M${x2} ${y2} L${bx + px} ${by + py} L${bx - px} ${by - py} Z`}
        fill="currentColor"
      />
    </g>
  )
}

interface CrossProps {
  readonly x: number
  readonly y: number
  readonly s?: number
  readonly opacity?: number
}

/** A ×: the into-the-page magnetic field mark. */
const Cross = ({ x, y, s = 2.6, opacity = 0.38 }: CrossProps) => (
  <g opacity={opacity} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
    <line x1={x - s} y1={y - s} x2={x + s} y2={y + s} />
    <line x1={x - s} y1={y + s} x2={x + s} y2={y - s} />
  </g>
)

interface LineProps {
  readonly d: string
  readonly width?: number
  readonly opacity?: number
  readonly dash?: string
}

/** A stroked open path; `dash` switches it to a guide. */
const Stroke = ({ d, width = 2.2, opacity = 1, dash }: LineProps) => (
  <path
    d={d}
    fill="none"
    stroke="currentColor"
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
    opacity={opacity}
    {...dash === undefined ? {} : { strokeDasharray: dash }}
  />
)

interface DotProps {
  readonly x: number
  readonly y: number
  readonly r?: number
  readonly opacity?: number
}

const Dot = ({ x, y, r = 2.6, opacity = 1 }: DotProps) => (
  <circle cx={x} cy={y} r={r} fill="currentColor" opacity={opacity} />
)

interface ChargeProps {
  readonly x: number
  readonly y: number
  readonly sign: '+' | '-'
  readonly r?: number
}

/** A filled source charge with its polarity knocked out of the fill. */
const Charge = ({ x, y, sign, r = 4.4 }: ChargeProps) => (
  <g>
    <circle cx={x} cy={y} r={r} fill="currentColor" />
    <g stroke="var(--dsw-alias-bg-base, #fff)" strokeWidth={1.5} strokeLinecap="round">
      <line x1={x - r * 0.45} y1={y} x2={x + r * 0.45} y2={y} />
      {sign === '+' ? <line x1={x} y1={y - r * 0.45} x2={x} y2={y + r * 0.45} /> : null}
    </g>
  </g>
)

/* ----------------------------------------------------------------- mechanics -- */

const UniformLinearArt = () => (
  <>
    <Stroke d="M10 47 H110" width={1.6} opacity={0.35} />
    {[26, 50, 74, 98].map((x, index) => (
      <g key={x}>
        <Dot x={x} y={40} r={3} opacity={0.3 + index * 0.23} />
        <Stroke d={`M${x} 45 V49`} width={1.4} opacity={0.3} />
      </g>
    ))}
    <Arrow x1={98} y1={28} x2={114} y2={28} width={2.4} />
    <Stroke d="M10 21 H30" width={1.6} opacity={0.25} />
  </>
)

const UniformAccelerationArt = () => (
  <>
    <Stroke d="M10 47 H110" width={1.6} opacity={0.35} />
    {[18, 34, 56, 86].map((x, index) => (
      <g key={x}>
        <Dot x={x} y={40} r={3} opacity={0.3 + index * 0.23} />
        <Stroke d={`M${x} 45 V49`} width={1.4} opacity={0.3} />
      </g>
    ))}
    <Arrow x1={78} y1={26} x2={108} y2={26} width={2.4} />
    <Stroke d="M84 20.5 L90 26 L84 31.5" width={2} opacity={0.55} />
  </>
)

const PROJECTILE_TRAIL: readonly (readonly [number, number])[] =
  [[52, 25.5], [70, 32], [87, 42], [100, 53]]

const ProjectileHorizontalArt = () => (
  <>
    <Stroke d="M8 22 H34 V27" width={2} opacity={0.5} />
    <Dot x={32} y={18.5} r={3} />
    <Arrow x1={36} y1={18.5} x2={54} y2={18.5} width={2} opacity={0.8} />
    <Stroke d="M34 22 C58 25 84 36 104 58" dash="1 6" width={2.2} opacity={0.75} />
    {PROJECTILE_TRAIL.map(([x, y], index) => (
      <Dot key={x} x={x} y={y} r={2.2} opacity={0.35 + index * 0.2} />
    ))}
    <Stroke d="M46 60 H112" width={1.6} opacity={0.3} />
  </>
)

const ProjectileObliqueArt = () => (
  <>
    <Stroke d="M8 56 H112" width={1.6} opacity={0.35} />
    <Stroke d="M14 56 C34 14 76 12 106 56" dash="1 6" width={2.2} opacity={0.75} />
    <Dot x={59} y={23.5} r={2.4} opacity={0.85} />
    <Stroke d="M14 56 L36 34" width={1.4} opacity={0.3} />
    <Stroke d="M26 56 A12 12 0 0 0 22.5 47.5" width={1.4} opacity={0.45} />
    <Arrow x1={14} y1={56} x2={31} y2={39} width={2.4} />
  </>
)

const NewtonLawArt = () => (
  <>
    <Stroke d="M8 52 H112" width={1.6} opacity={0.4} />
    {[20, 44, 68, 92].map(x => (
      <Stroke key={x} d={`M${x} 60 l6 -8`} width={1.3} opacity={0.22} />
    ))}
    <rect x={48} y={30} width={26} height={22} rx={3} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={18} y1={41} x2={46} y2={41} width={2.6} />
    <Arrow x1={80} y1={24} x2={100} y2={24} width={2} opacity={0.55} head={4.2} />
  </>
)

const InclineArt = () => (
  <>
    <Stroke d="M14 56 H106 V22 Z" width={2} opacity={0.6} />
    <rect x={46} y={26.5} width={17} height={17} rx={2.4} transform="rotate(-20.3 54.5 35)" fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={57} y1={44} x2={57} y2={60} width={1.8} opacity={0.6} head={4.4} />
    <Arrow x1={52} y1={28} x2={46.5} y2={13} width={1.8} opacity={0.6} head={4.4} />
  </>
)

/* ------------------------------------------------------------------ electric -- */

const PointChargeArt = () => (
  <>
    <circle cx={60} cy={34} r={19} fill="none" stroke="currentColor" strokeWidth={1.3} strokeDasharray="1 5" opacity={0.5} />
    {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
      const ux = Math.cos((deg * Math.PI) / 180)
      const uy = Math.sin((deg * Math.PI) / 180)
      return (
        <Arrow
          key={deg}
          x1={60 + ux * 8}
          y1={34 + uy * 8}
          x2={60 + ux * 27}
          y2={34 + uy * 27}
          width={1.7}
          opacity={deg % 90 === 0 ? 0.85 : 0.45}
          head={4.2}
        />
      )
    })}
    <Charge x={60} y={34} sign="+" />
  </>
)

const MultiPointChargeArt = () => (
  <>
    <Stroke d="M42 27 C52 17 68 17 78 27" width={1.7} opacity={0.55} />
    <Stroke d="M42 41 C52 51 68 51 78 41" width={1.7} opacity={0.55} />
    <Arrow x1={44} y1={34} x2={74} y2={34} width={1.7} opacity={0.8} head={4.4} />
    <Stroke d="M30 26 L22 18" width={1.4} opacity={0.3} />
    <Stroke d="M30 42 L22 50" width={1.4} opacity={0.3} />
    <Stroke d="M90 26 L98 18" width={1.4} opacity={0.3} />
    <Stroke d="M90 42 L98 50" width={1.4} opacity={0.3} />
    <Charge x={36} y={34} sign="+" />
    <Charge x={84} y={34} sign="-" />
  </>
)

const UniformElectricArt = () => (
  <>
    <circle cx={60} cy={36} r={19} fill="none" stroke="currentColor" strokeWidth={1.6} strokeDasharray="2 5" opacity={0.6} />
    <Charge x={60} y={36} sign="+" r={4} />
    <Dot x={76.3} y={26.4} r={2.8} />
    <Arrow x1={78} y1={24.5} x2={90} y2={14.5} width={2} head={4.6} />
    <Stroke d="M60 36 L74 27.5" width={1.3} opacity={0.35} dash="1 4" />
  </>
)

const ParallelPlateArt = () => (
  <>
    <Stroke d="M22 16 H98" width={2.6} />
    <Stroke d="M22 52 H98" width={2.6} opacity={0.55} />
    {[38, 60, 82].map(x => (
      <Arrow key={x} x1={x} y1={22} x2={x} y2={45} width={1.5} opacity={0.35} head={4} />
    ))}
    <Dot x={12} y={32} r={2.8} />
    <Stroke d="M8 32 H30 C56 32 76 36 96 47" width={2.4} />
    <Arrow x1={88} y1={44.2} x2={98} y2={48} width={2.4} head={5} />
  </>
)

/* ------------------------------------------------------------------ magnetic -- */

const MagneticCircularArt = () => (
  <>
    {[38, 60, 82].flatMap(x => [22, 46].map(y => <Cross key={`${x}-${y}`} x={x} y={y} />))}
    <circle cx={60} cy={34} r={21} fill="none" stroke="currentColor" strokeWidth={2.2} opacity={0.85} />
    <Dot x={81} y={34} r={3} />
    <Arrow x1={81} y1={30} x2={81} y2={14} width={2.2} />
    <Arrow x1={77} y1={34} x2={66} y2={34} width={1.5} opacity={0.45} head={4} />
  </>
)

/* ----------------------------------------------------------------- composite -- */

const VelocitySelectorArt = () => (
  <>
    <rect x={28} y={16} width={64} height={36} rx={4} fill="none" stroke="currentColor" strokeWidth={1.6} opacity={0.45} />
    {[42, 78].map(x => (
      <Arrow key={x} x1={x} y1={21} x2={x} y2={33} width={1.4} opacity={0.35} head={3.6} />
    ))}
    <Cross x={42} y={44} />
    <Cross x={78} y={44} />
    <Dot x={18} y={34} r={2.8} />
    <Stroke d="M8 34 H104" width={2.4} />
    <Arrow x1={100} y1={34} x2={112} y2={34} width={2.4} />
    <Arrow x1={60} y1={29} x2={60} y2={19} width={1.8} opacity={0.75} head={4.2} />
    <Arrow x1={60} y1={39} x2={60} y2={49} width={1.8} opacity={0.75} head={4.2} />
  </>
)

const MassSpectrometerArt = () => (
  <>
    <Stroke d="M10 28 H34 M10 40 H34" width={1.7} opacity={0.45} />
    <Dot x={14} y={34} r={2.6} />
    <Stroke d="M8 34 H48" width={2.2} />
    <Stroke d="M48 34 A19 19 0 0 1 86 34" width={2.4} />
    <Arrow x1={86} y1={30} x2={86} y2={36} width={2.4} head={4.6} />
    <Stroke d="M40 34 H100" width={1.7} opacity={0.4} />
    {[92, 98].map(x => (
      <Stroke key={x} d={`M${x} 34 V29`} width={1.4} opacity={0.5} />
    ))}
    <Cross x={60} y={22} />
    <Cross x={74} y={26} />
  </>
)

const CompositeEBArt = () => (
  <>
    <rect x={26} y={14} width={68} height={40} rx={4} fill="none" stroke="currentColor" strokeWidth={1.6} opacity={0.4} />
    <Arrow x1={40} y1={20} x2={40} y2={32} width={1.4} opacity={0.35} head={3.6} />
    <Arrow x1={66} y1={20} x2={66} y2={32} width={1.4} opacity={0.35} head={3.6} />
    <Cross x={52} y={44} />
    <Cross x={80} y={44} />
    <Dot x={12} y={34} r={2.8} />
    <Stroke d="M8 34 C22 34 26 26 40 26 C54 26 54 42 68 42 C82 42 84 27 98 27" width={2.4} />
    <Arrow x1={94} y1={27.6} x2={106} y2={26.5} width={2.4} />
  </>
)

const CompositeEBGArt = () => (
  <>
    <rect x={26} y={12} width={68} height={44} rx={4} fill="none" stroke="currentColor" strokeWidth={1.6} opacity={0.4} />
    <Arrow x1={42} y1={18} x2={42} y2={29} width={1.4} opacity={0.35} head={3.6} />
    <Cross x={66} y={22} />
    <Cross x={44} y={42} />
    <Dot x={12} y={28} r={2.8} />
    <Stroke d="M8 28 C24 28 32 22 44 27 C58 33 62 44 76 48 C86 51 92 52 100 54" width={2.4} />
    <Arrow x1={96} y1={53} x2={107} y2={55.5} width={2.4} />
    <Arrow x1={84} y1={30} x2={84} y2={42} width={1.8} opacity={0.7} head={4.2} />
  </>
)

const MultiRegionArt = () => (
  <>
    <Stroke d="M44 12 V56" width={1.4} opacity={0.35} dash="3 4" />
    <Stroke d="M78 12 V56" width={1.4} opacity={0.35} dash="3 4" />
    <Cross x={56} y={20} />
    <Cross x={68} y={44} />
    <Arrow x1={88} y1={18} x2={88} y2={30} width={1.4} opacity={0.35} head={3.6} />
    <Arrow x1={102} y1={18} x2={102} y2={30} width={1.4} opacity={0.35} head={3.6} />
    <Dot x={12} y={30} r={2.8} />
    <Stroke d="M8 30 H44" width={2.4} />
    <Stroke d="M44 30 A15 15 0 0 1 78 41" width={2.4} />
    <Stroke d="M78 41 C88 46 96 50 104 55" width={2.4} />
    <Arrow x1={100} y1={52.7} x2={109} y2={57.5} width={2.4} />
  </>
)

const CyclotronArt = () => (
  <>
    <Stroke d="M56 12 A22 22 0 0 0 56 56" width={1.8} opacity={0.5} />
    <Stroke d="M56 12 V56" width={1.8} opacity={0.5} />
    <Stroke d="M64 12 A22 22 0 0 1 64 56" width={1.8} opacity={0.5} />
    <Stroke d="M64 12 V56" width={1.8} opacity={0.5} />
    <Stroke d="M60 34 a5 5 0 0 1 5 -5 a7.5 7.5 0 0 1 7.5 7.5 a11 11 0 0 1 -11 11 a15 15 0 0 1 -15 -15 a19 19 0 0 1 19 -19" width={2.2} />
    <Arrow x1={62} y1={13.6} x2={68} y2={15} width={2.2} head={4.6} />
  </>
)

/* ------------------------------------------------------------------- circuit -- */

interface BatteryProps {
  /** Centre of the plate pair on a horizontal bottom wire. */
  readonly x: number
  readonly y: number
}

/** Battery on a horizontal wire: long thin positive plate right, short thick −. */
const BatteryPlates = ({ x, y }: BatteryProps) => (
  <g stroke="currentColor" strokeLinecap="round">
    <line x1={x + 3} y1={y - 8} x2={x + 3} y2={y + 8} strokeWidth={2} />
    <line x1={x - 3} y1={y - 4.4} x2={x - 3} y2={y + 4.4} strokeWidth={3.6} strokeLinecap="butt" />
  </g>
)

interface MeterProps {
  readonly x: number
  readonly y: number
}

/** Round meter face with a needle; the letter stays off artwork (no text rule). */
const MeterFace = ({ x, y }: MeterProps) => (
  <>
    <circle cx={x} cy={y} r={7} fill="none" stroke="currentColor" strokeWidth={2} />
    <Stroke d={`M${x} ${y + 3} L${x + 3.4} ${y - 3.4}`} width={1.5} opacity={0.75} />
  </>
)

interface BoxProps {
  readonly x: number
  readonly y: number
  readonly w?: number
  readonly h?: number
}

/** Resistor body centred at (x, y). */
const ResistorBox = ({ x, y, w = 20, h = 9 }: BoxProps) => (
  <rect
    x={x - w / 2}
    y={y - h / 2}
    width={w}
    height={h}
    rx={1}
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
  />
)

const SeriesCircuitArt = () => (
  <>
    <Stroke d="M22 14 H34 M54 14 H66 M86 14 H98 V54 H64" width={2} opacity={0.85} />
    <ResistorBox x={44} y={14} />
    <ResistorBox x={76} y={14} />
    <BatteryPlates x={61} y={54} />
    <Stroke d="M58 54 H22 V41 M22 27 V14" width={2} opacity={0.85} />
    <MeterFace x={22} y={34} />
  </>
)

const ParallelCircuitArt = () => (
  <>
    <Stroke d="M26 18 H94 V50 H26 M26 18 V29 M26 39 V50" width={2} opacity={0.85} />
    <Stroke d="M18 31 H34" width={2} />
    <line x1={22} y1={37} x2={30} y2={37} stroke="currentColor" strokeWidth={3.6} />
    <Stroke d="M46 18 V25 M46 43 V50 M74 18 V25 M74 43 V50" width={2} opacity={0.85} />
    <ResistorBox x={46} y={34} w={9} h={18} />
    <ResistorBox x={74} y={34} w={9} h={18} />
    <Dot x={46} y={18} r={2} />
    <Dot x={74} y={18} r={2} />
    <Dot x={46} y={50} r={2} />
    <Dot x={74} y={50} r={2} />
  </>
)

const MixedCircuitArt = () => (
  <>
    <Stroke d="M14 22 H26 M44 22 H56" width={2} opacity={0.85} />
    <ResistorBox x={35} y={22} w={18} />
    <Stroke d="M56 22 V12 H64 M82 12 H94 V22 M56 22 V32 H64 M82 32 H94 V22" width={2} opacity={0.85} />
    <ResistorBox x={73} y={12} w={18} />
    <ResistorBox x={73} y={32} w={18} />
    <Dot x={56} y={22} r={2} />
    <Dot x={94} y={22} r={2} />
    <Stroke d="M94 22 V54 H64" width={2} opacity={0.85} />
    <BatteryPlates x={61} y={54} />
    <Stroke d="M58 54 H14 V22" width={2} opacity={0.85} />
  </>
)

const RheostatCircuitArt = () => (
  <>
    <Stroke d="M22 14 H38 M64 14 H98 V54 H64" width={2} opacity={0.85} />
    <ResistorBox x={51} y={14} w={26} />
    <Arrow x1={42} y1={24} x2={59} y2={5.5} width={1.7} head={4.2} />
    <BatteryPlates x={61} y={54} />
    <Stroke d="M58 54 H22 V41 M22 27 V14" width={2} opacity={0.85} />
    <MeterFace x={22} y={34} />
  </>
)

const EmfMeasurementArt = () => (
  <>
    <Stroke d="M98 54 H64" width={2} opacity={0.85} />
    <BatteryPlates x={61} y={54} />
    <Stroke d="M58 54 H22 V14 H36 M60 14 H98 V27 M98 41 V54" width={2} opacity={0.85} />
    <ResistorBox x={48} y={14} w={24} />
    <Arrow x1={40} y1={24} x2={55} y2={5.5} width={1.7} head={4.2} />
    <MeterFace x={98} y={34} />
    <MeterFace x={61} y={36} />
    <Stroke d="M54 36 H47 V54 M68 36 H75 V54" width={1.5} opacity={0.6} />
    <Dot x={47} y={54} r={2} />
    <Dot x={75} y={54} r={2} />
  </>
)

/* -------------------------------------------------------------- junior high -- */

/** 测平均速度: a gentle ramp, the cart sampled at widening spacing, a stopwatch. */
const AverageSpeedArt = () => (
  <>
    <Stroke d="M14 24 L106 54 H14 Z" width={2.2} />
    <Stroke d="M20 18 v9 M100 46 v9" width={1.5} opacity={0.5} />
    <Dot x={32} y={27} r={2.4} opacity={0.55} />
    <Dot x={56} y={35} r={2.4} opacity={0.75} />
    <Dot x={82} y={44} r={2.4} />
    <circle cx={96} cy={17} r={9} fill="none" stroke="currentColor" strokeWidth={1.8} />
    <Stroke d="M96 11.5 V17 l4 2.6" width={1.5} />
    <Stroke d="M96 6.4 v2 M92.5 7.2 l1.4 1.6" width={1.4} opacity={0.6} />
  </>
)

/** 伏安法测电阻: the Rx box in a loop with the series meter and the tapped voltmeter. */
const VaResistanceArt = () => (
  <>
    <Stroke d="M16 16 H46 M74 16 H104 M16 16 V52 H51.5 M104 16 V52 H68.5" width={2} />
    <rect x={46} y={10.5} width={28} height={11} fill="none" stroke="currentColor" strokeWidth={2.2} />
    <circle cx={60} cy={52} r={8.5} fill="none" stroke="currentColor" strokeWidth={2} />
    <Stroke d="M60 56 l4.4-6.6" width={1.6} />
    <Stroke d="M50 21.5 V33.5 M70 21.5 V33.5" width={1.5} opacity={0.5} />
    <circle cx={60} cy={37} r={7} fill="none" stroke="currentColor" strokeWidth={1.8} />
    <Stroke d="M60 40.2 l3.4-5.2" width={1.4} />
    <Stroke d="M50 33.5 h20" width={1.5} opacity={0.5} />
  </>
)

/** 测小灯泡电功率: the circle-cross bulb fed through a rheostat, meter in loop. */
const BulbPowerArt = () => (
  <>
    <Stroke d="M14 18 H44 M68 18 H106 M14 18 V52 H36 M106 18 V52 H86" width={2} />
    <circle cx={56} cy={18} r={12} fill="none" stroke="currentColor" strokeWidth={2.2} />
    <Stroke d="M47.8 9.8 64.2 26.2 M64.2 9.8 47.8 26.2" width={1.8} />
    <rect x={36} y={47} width={28} height={10} fill="none" stroke="currentColor" strokeWidth={2} />
    <Arrow x1={42} y1={38} x2={54} y2={44.5} width={1.6} head={4} />
    <circle cx={75} cy={52} r={7} fill="none" stroke="currentColor" strokeWidth={1.8} />
    <Stroke d="M75 55.4 l3.4-5.2" width={1.4} />
  </>
)

/** 杠杆平衡: a tilted beam on its fulcrum, unequal loads at unequal arms. */
const LeverBalanceArt = () => (
  <>
    <Stroke d="M14 26 L106 38" width={2.4} />
    <Stroke d="M60 33 L48 58 H72 Z" width={2} />
    <Stroke d="M24 27.5 V38" width={1.5} opacity={0.6} />
    <rect x={17} y={38} width={14} height={12} fill="none" stroke="currentColor" strokeWidth={2} />
    <Stroke d="M96 36.8 V44" width={1.5} opacity={0.6} />
    <rect x={91.5} y={44} width={9} height={8} fill="none" stroke="currentColor" strokeWidth={1.8} />
    <Stroke d="M60 22 V30" width={1.4} opacity={0.4} dash="1 3" />
  </>
)

/* ---------------------------------------------------------------- collision -- */

/** 弹性碰撞: equal balls approaching head-on, opposite arrows. */
const CollisionElasticArt = () => (
  <>
    <Stroke d="M10 50 H110" width={1.6} opacity={0.35} />
    {[26, 40, 54, 68, 82, 96].map(x => (
      <Stroke key={x} d={`M${x} 54 v4`} width={1.3} opacity={0.22} />
    ))}
    <circle cx={38} cy={38} r={12} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <circle cx={82} cy={38} r={12} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={52} y1={25} x2={66} y2={25} width={2} opacity={0.8} />
    <Arrow x1={68} y1={51} x2={54} y2={51} width={2} opacity={0.8} />
  </>
)

/** 非弹性碰撞: a heavy ball chasing a light one, with a restitution note. */
const CollisionInelasticArt = () => (
  <>
    <Stroke d="M10 50 H110" width={1.6} opacity={0.35} />
    <circle cx={40} cy={38} r={14} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <circle cx={86} cy={38} r={9} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={24} y1={27} x2={56} y2={27} width={2.4} />
    <Stroke d="M62 24 l4.5 5.5 -4.5 5.5" width={1.8} opacity={0.55} />
  </>
)

/** 完全非弹性碰撞: two balls already stuck together, one shared arrow. */
const CollisionPerfectlyInelasticArt = () => (
  <>
    <Stroke d="M10 50 H110" width={1.6} opacity={0.35} />
    <circle cx={52} cy={38} r={10} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <circle cx={70} cy={38} r={10} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={32} y1={26} x2={62} y2={26} width={2.4} />
    <Stroke d="M90 22 l5.5 5 -5.5 5" width={1.8} opacity={0.55} />
  </>
)

/** v–t 图像: axes, a rising v–t line, and the shaded trapezoid it displaces. */
const VtAreaArt = () => (
  <>
    <Stroke d="M18 12 V54 H108" width={2} opacity={0.8} />
    <path d="M18 40 L92 20 V54 H18 Z" fill="currentColor" fillOpacity={0.14} />
    <Stroke d="M18 40 L92 20" width={2.4} />
    <Stroke d="M92 20 V54" width={1.4} opacity={0.5} dash="2 3" />
    <Stroke d="M18 40 H8" width={1.4} opacity={0.5} />
    <Dot x={18} y={40} r={2.4} />
    <Arrow x1={100} y1={54} x2={110} y2={54} width={1.6} opacity={0.6} head={4} />
    <Arrow x1={18} y1={54} x2={18} y2={12} width={1.6} opacity={0.6} head={4} />
  </>
)

/** 力的合成: two perpendicular pulls from a block and the resultant diagonal. */
const ForceCompositionArt = () => (
  <>
    <rect x={48} y={32} width={18} height={18} rx={2.4} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={48} y1={41} x2={18} y2={41} width={2.4} />
    <Arrow x1={57} y1={32} x2={57} y2={10} width={2.4} />
    <Arrow x1={60} y1={28} x2={88} y2={14} width={2.4} opacity={0.85} />
    <Stroke d="M48 32 L88 14 M66 50 L96 32" width={1.3} opacity={0.4} dash="3 3" />
    <Stroke d="M66 32 L96 32 L96 50" width={1.3} opacity={0.35} dash="3 3" />
  </>
)

/** 共点力平衡: three arrows out of one point at 120°, no resultant. */
const ConcurrentEquilibriumArt = () => (
  <>
    <Dot x={60} y={34} r={4} />
    <Arrow x1={60} y1={34} x2={94} y2={34} width={2.2} />
    <Arrow x1={60} y1={34} x2={43} y2={14} width={2.2} />
    <Arrow x1={60} y1={34} x2={43} y2={54} width={2.2} />
    <Stroke d="M60 34 m7 0 a7 7 0 0 1 -3.5 6" width={1.3} opacity={0.5} />
    <Stroke d="M60 34 m-7 0 a7 7 0 0 1 3.5 -6" width={1.3} opacity={0.5} />
  </>
)

/** 超重失重: a person on the lift floor; the N arrow visibly outweighs mg. */
const ApparentWeightArt = () => (
  <>
    <Stroke d="M34 14 H86 V54 H34 Z" width={1.8} opacity={0.55} />
    <rect x={50} y={30} width={20} height={14} rx={2.4} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={60} y1={44} x2={60} y2={20} width={2.6} />
    <Arrow x1={60} y1={44} x2={60} y2={58} width={1.8} opacity={0.6} head={4.2} />
    <Arrow x1={94} y1={48} x2={94} y2={30} width={2} opacity={0.7} />
    <Arrow x1={26} y1={48} x2={26} y2={30} width={2} opacity={0.7} />
  </>
)

/** 追及相遇: two lanes, a fast dot closing on a slow one toward the meet flag. */
const ChaseMeetingArt = () => (
  <>
    <Stroke d="M8 28 H112 M8 48 H112" width={1.5} opacity={0.4} dash="4 3" />
    <Dot x={30} y={28} r={3.4} />
    <Dot x={64} y={48} r={3.4} opacity={0.7} />
    <Arrow x1={36} y1={28} x2={58} y2={28} width={2.4} />
    <Arrow x1={70} y1={48} x2={84} y2={48} width={1.7} opacity={0.6} />
    <Stroke d="M96 14 V56" width={2} />
    <Stroke d="M96 14 l12 4 -12 4" width={1.8} />
    <Stroke d="M30 22 V56 M64 42 V56" width={1.2} opacity={0.4} dash="2 3" />
  </>
)

/** 胡克定律: a ceiling spring stretching under a hanging load. */
const HookeLawArt = () => (
  <>
    <Stroke d="M40 10 H80" width={2.2} opacity={0.7} />
    {[44, 54, 64, 74].map(x => (
      <Stroke key={x} d={`M${x} 7 v3`} width={1.3} opacity={0.4} />
    ))}
    <Stroke d="M60 10 V14" width={2} />
    <path d="M60 14 l-6 4 12 4 -12 4 12 4 -12 4 12 4 -6 4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" />
    <rect x={52} y={44} width={16} height={12} rx={2} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={88} y1={30} x2={88} y2={50} width={1.8} opacity={0.6} head={4.2} />
    <Stroke d="M76 50 H84" width={1.4} opacity={0.5} />
  </>
)

/** 弹簧振子: wall plate, horizontal coil, and a block mid-swing. */
const SpringOscillatorArt = () => (
  <>
    <Stroke d="M14 14 V50" width={2.2} opacity={0.7} />
    {[20, 30, 40].map(y => (
      <Stroke key={y} d={`M14 ${y} l-5 4`} width={1.2} opacity={0.35} />
    ))}
    <path d="M14 32 h6 l4 -7 4 14 4 -14 4 14 4 -14 4 14 4 -7 h8" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" />
    <rect x={52} y={22} width={18} height={18} rx={2} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Stroke d="M86 32 h20" width={1.5} opacity={0.55} dash="1 4" />
    <Arrow x1={70} y1={14} x2={88} y2={14} width={1.7} opacity={0.6} head={4} />
    <Arrow x1={88} y1={18} x2={70} y2={18} width={1.7} opacity={0.45} head={4} />
  </>
)

/** 单摆: ceiling mount, string swung off the dashed rest line, bob. */
const PendulumArt = () => (
  <>
    <Stroke d="M38 8 H82" width={2.2} opacity={0.7} />
    {[46, 58, 70].map(x => (
      <Stroke key={x} d={`M${x} 8 l-4 -4`} width={1.2} opacity={0.35} />
    ))}
    <Stroke d="M60 8 V50" width={1.4} opacity={0.5} dash="1 4" />
    <Stroke d="M60 8 L44 40" width={2} />
    <circle cx={42.4} cy={44} r={5.4} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <path d="M60 50 A42 42 0 0 0 48 47.4" fill="none" stroke="currentColor" strokeWidth={1.4} opacity={0.55} strokeDasharray="2 3" />
    <Arrow x1={78} y1={30} x2={70} y2={40} width={1.6} opacity={0.6} head={4} />
  </>
)

/** 静动摩擦: a block on rough ground, pull vs friction arrows nearly balanced. */
const FrictionStaticArt = () => (
  <>
    <Stroke d="M10 50 H110" width={1.8} opacity={0.6} />
    {[18, 34, 50, 66, 82, 98].map(x => (
      <Stroke key={x} d={`M${x} 52 l5 -5`} width={1.2} opacity={0.35} />
    ))}
    <rect x={44} y={28} width={28} height={20} rx={2.4} fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={2} />
    <Arrow x1={72} y1={38} x2={100} y2={38} width={2.4} />
    <Arrow x1={44} y1={38} x2={22} y2={38} width={2.4} opacity={0.8} />
    <Stroke d="M58 14 V24" width={1.5} opacity={0.5} />
    <Arrow x1={58} y1={14} x2={58} y2={24} width={1.5} opacity={0.5} head={4} />
  </>
)

/** 浮力: a beaker, the waterline, a submerged block with upthrust vs. weight. */
const BuoyancyArt = () => (
  <>
    <Stroke d="M32 12 V56 H88 V12" width={2.2} />
    <Stroke d="M34 24 H86" width={1.5} opacity={0.5} dash="4 3" />
    <rect x={50} y={30} width={20} height={16} fill="none" stroke="currentColor" strokeWidth={2.2} />
    <Arrow x1={60} y1={29} x2={60} y2={15} width={2} />
    <Arrow x1={60} y1={47} x2={60} y2={55} width={1.6} opacity={0.6} />
    <Dot x={42} y={34} r={1.4} opacity={0.4} />
    <Dot x={78} y={40} r={1.4} opacity={0.4} />
  </>
)

/** 压强: the SAME block twice — lying flat, then standing on its narrow face —
    under two arrows of identical length, because the force never changed. */
const SolidPressureArt = () => (
  <>
    <Stroke d="M8 58 H112" width={1.6} opacity={0.35} />
    <rect
      x={18}
      y={46}
      width={44}
      height={12}
      rx={2}
      fill="currentColor"
      fillOpacity={0.14}
      stroke="currentColor"
      strokeWidth={2.2}
    />
    <rect
      x={82}
      y={22}
      width={12}
      height={36}
      rx={2}
      fill="currentColor"
      fillOpacity={0.14}
      stroke="currentColor"
      strokeWidth={2.2}
    />
    <Arrow x1={40} y1={22} x2={40} y2={44} width={2.4} />
    <Arrow x1={88} y1={2} x2={88} y2={18} width={2.4} />
    <Stroke d="M22 61 H58" width={1.4} opacity={0.4} dash="3 3" />
    <Stroke d="M84 61 H92" width={1.4} opacity={0.4} dash="3 3" />
  </>
)

/** 液体压强: one probe shallow, one deep, each with its own depth guide from
    the surface — the deeper dot is heavier because it reads the larger pressure. */
const LiquidPressureArt = () => (
  <>
    <Stroke d="M18 14 V58 H102 V14" width={2.2} />
    <Stroke d="M20 26 H100" width={1.5} opacity={0.5} dash="4 3" />
    <Stroke d="M44 26 V37" width={1.3} opacity={0.4} dash="3 3" />
    <Stroke d="M76 26 V51" width={1.3} opacity={0.4} dash="3 3" />
    <Dot x={44} y={38.5} r={2.8} opacity={0.5} />
    <Dot x={76} y={52.5} r={3.6} opacity={0.95} />
    <Dot x={60} y={34} r={1.3} opacity={0.3} />
    <Dot x={88} y={44} r={1.3} opacity={0.3} />
  </>
)

/** 大气压: the Torricelli tube with its vacuum and mercury column, beside the
    Magdeburg pair that the same pressure holds shut. */
const AtmosphericPressureArt = () => (
  <>
    <Stroke d="M12 44 V51 H48 V44" width={2.2} />
    <Stroke d="M24 51 V10 H36 V51" width={2.2} />
    <rect x={25.4} y={18} width={9.2} height={33} fill="currentColor" fillOpacity={0.22} />
    <rect x={15} y={45.6} width={30} height={4.4} fill="currentColor" fillOpacity={0.22} />
    <Stroke d="M82 25 a13 13 0 0 1 0 26" width={2.2} />
    <Stroke d="M82 25 a13 13 0 0 0 0 26" width={2.2} />
    <Arrow x1={96} y1={38} x2={112} y2={38} width={2.2} />
    <Arrow x1={68} y1={38} x2={52} y2={38} width={2.2} />
  </>
)

/* -------------------------------------------------------------------- optics -- */

/** 平面镜成像: candle before the glass plate, mirrored dashes behind it. */
const PlaneMirrorArt = () => (
  <>
    <Stroke d="M10 52 H110" width={1.6} opacity={0.35} />
    <Stroke d="M60 12 V52" width={2.6} />
    {[17, 27, 37, 47].map(y => (
      <Stroke key={y} d={`M61.5 ${y + 4} L68 ${y - 3}`} width={1.3} opacity={0.4} />
    ))}
    <Stroke d="M34 30 V52" width={2.4} />
    <Stroke d="M34 30 c-3.5 -4.5 3.5 -7.5 0 -12 c5 3 4.5 8 0 12" width={1.8} />
    <Stroke d="M86 30 V52" width={2.4} opacity={0.5} dash="4 3" />
    <Stroke d="M86 30 c-3.5 -4.5 3.5 -7.5 0 -12" width={1.6} opacity={0.5} dash="3 3" />
    <Stroke d="M36 34 L60 26 M60 26 L42 20" width={1.4} opacity={0.55} />
    <Stroke d="M60 26 L84 33.5" width={1.3} opacity={0.4} dash="2 3" />
  </>
)

/** 凸透镜成像: candle, lens with F marks, inverted image caught on the screen. */
const ConvexLensArt = () => (
  <>
    <Stroke d="M8 36 H112" width={1.5} opacity={0.35} dash="5 4" />
    <Stroke d="M60 12 V60" width={2.4} />
    <Stroke d="M56.5 16 L60 12 L63.5 16 M56.5 56 L60 60 L63.5 56" width={2} />
    {[42, 78].map(x => (
      <Stroke key={x} d={`M${x} 33 V39`} width={1.5} opacity={0.5} />
    ))}
    <Stroke d="M24 36 V18" width={2.4} />
    <Stroke d="M20.8 22 L24 18 L27.2 22" width={2} />
    <Stroke d="M24 18 H60 L96 47 M24 18 L96 47" width={1.4} opacity={0.55} />
    <Stroke d="M96 47 V36" width={2.4} opacity={0.85} />
    <Stroke d="M92.8 43 L96 47 L99.2 43" width={2} opacity={0.85} />
    <Stroke d="M103 20 V54" width={2.6} opacity={0.6} />
  </>
)

/** 凹面镜成像: candle, concave mirror with F/C marks, inverted image in front. */
const ConcaveMirrorArt = () => (
  <>
    <Stroke d="M8 36 H112" width={1.5} opacity={0.35} dash="5 4" />
    <Stroke d="M92 14 q9 22 0 44" width={2.4} />
    {([[20, 94.1], [29, 96], [43, 96], [52, 94.4]] as const).map(([y, x]) => (
      <Stroke key={y} d={`M${x + 1.5} ${y + 3} L${x + 6.5} ${y - 3}`} width={1.2} opacity={0.4} />
    ))}
    {[73, 50].map(x => (
      <Stroke key={x} d={`M${x} 33 V39`} width={1.5} opacity={0.5} />
    ))}
    <Stroke d="M30 36 V18" width={2.4} />
    <Stroke d="M26.8 22 L30 18 L33.2 22" width={2} />
    <Stroke d="M30 18 H93.5 L60 47 M30 18 L96.5 36 L60 47" width={1.4} opacity={0.55} />
    <Stroke d="M60 36 V47" width={2.4} opacity={0.85} />
    <Stroke d="M56.8 43 L60 47 L63.2 43" width={2} opacity={0.85} />
  </>
)

/** 凸面镜后视镜: object, diverging mirror, small upright virtual image behind. */
const ConvexMirrorArt = () => (
  <>
    <Stroke d="M8 36 H112" width={1.5} opacity={0.35} dash="5 4" />
    <Stroke d="M92 14 q-9 22 0 44" width={2.4} />
    {([[20, 89.9], [29, 87.9], [43, 87.9], [52, 89.9]] as const).map(([y, x]) => (
      <Stroke key={y} d={`M${x + 1.5} ${y + 3} L${x + 6.5} ${y - 3}`} width={1.2} opacity={0.4} />
    ))}
    <Stroke d="M30 36 V24" width={2.4} />
    <Stroke d="M26.8 28 L30 24 L33.2 28" width={2} />
    <Stroke d="M30 24 H90.7 L70 10" width={1.4} opacity={0.55} />
    <Stroke d="M30 24 L92 36 L34 47.2" width={1.4} opacity={0.55} />
    <Stroke d="M90.7 24 L104 33 M92 36 L104 33" width={1.2} opacity={0.4} dash="4 3" />
    <Stroke d="M104 36 V33" width={2.4} opacity={0.85} />
    <Stroke d="M102.4 35 L104 33 L105.6 35" width={2} opacity={0.85} />
  </>
)

/* ------------------------------------------------------------------- thermal -- */

/** 晶体熔化: beaker over a flame, thermometer beside it, T–t curve behind. */
const CrystalMeltingArt = () => (
  <>
    <Stroke d="M18 16 V44 a6 6 0 0 0 6 6 H44 a6 6 0 0 0 6 -6 V16" width={2.4} />
    <Stroke d="M18 33 H50" width={1.5} opacity={0.5} dash="4 3" />
    <Stroke d="M34 54 q3 -4 0 -8" width={1.8} opacity={0.7} />
    <Stroke d="M27 54 q3 -4 0 -8" width={1.6} opacity={0.5} />
    <Stroke d="M41 54 q3 -4 0 -8" width={1.6} opacity={0.5} />
    <Stroke d="M60 10 V52" width={1.5} opacity={0.35} />
    <Stroke d="M60 52 H112" width={1.5} opacity={0.35} />
    <Stroke d="M62 48 L76 28 H96 L108 14" width={2.4} />
    <Dot x={76} y={28} r={2} />
    <Dot x={96} y={28} r={2} />
    <Stroke d="M8 12 V44" width={2.2} />
    <Stroke d="M8 30 V44" width={3.4} opacity={0.85} />
    <Dot x={8} y={47} r={3.4} />
  </>
)

/** 比热容对比: two beakers over flames, two T–t slopes of different steepness. */
const HeatCapacityArt = () => (
  <>
    <Stroke d="M10 18 V42 a4 4 0 0 0 4 4 H28 a4 4 0 0 0 4 -4 V18" width={2.2} />
    <Stroke d="M36 18 V42 a4 4 0 0 0 4 4 H50 a4 4 0 0 0 4 -4 V18" width={2.2} />
    <Stroke d="M20 50 q2.4 -3.2 0 -6.4" width={1.6} opacity={0.7} />
    <Stroke d="M46 50 q2.4 -3.2 0 -6.4" width={1.6} opacity={0.7} />
    <Stroke d="M62 12 V50" width={1.4} opacity={0.35} />
    <Stroke d="M62 50 H112" width={1.4} opacity={0.35} />
    <Stroke d="M64 44 L108 32" width={2.2} />
    <Stroke d="M64 44 L108 16" width={2.2} opacity={0.7} />
    <Dot x={108} y={32} r={2} />
    <Dot x={108} y={16} r={2} />
  </>
)

/* ----------------------------------------------------------------- acoustics -- */

/** 回声测距: speaker on open ground, wave arcs out to the hatched cliff. */
const EchoRangingArt = () => (
  <>
    <Stroke d="M10 54 H110" width={1.6} opacity={0.35} />
    <Stroke d="M16 44 h7 l8 -6 v16 l-8 -6 h-7 z" width={2.2} />
    <Stroke d="M40 39 a8 8 0 0 1 0 12" width={1.7} opacity={0.5} />
    <Stroke d="M48 35.5 a13.5 13.5 0 0 1 0 19" width={1.7} opacity={0.65} />
    <Stroke d="M56 32 a19 19 0 0 1 0 26" width={1.7} opacity={0.8} />
    <Stroke d="M96 14 V54" width={2.6} />
    {[19, 28, 37, 46].map(y => (
      <Stroke key={y} d={`M97.5 ${y + 4} L104 ${y - 3}`} width={1.3} opacity={0.4} />
    ))}
    <Arrow x1={64} y1={38} x2={92} y2={38} width={1.7} opacity={0.75} head={4.4} />
    <Arrow x1={92} y1={48} x2={64} y2={48} width={1.7} opacity={0.55} head={4.4} />
    <Dot x={78} y={38} r={2.6} />
  </>
)

/* ---------------------------------------------------------------- induction -- */

/** 切割磁感线: the marked field box, a rod on rails, the induced-current loop. */
const InductionBarArt = () => (
  <>
    <Stroke d="M14 16 H106 V52 H14 Z" width={1.4} opacity={0.5} dash="3 3" />
    {[24, 34, 44].map(x => (
      <g key={x}>
        <Stroke d={`M${x - 2.6} 24 l5.2 5.2 M${x + 2.6} 24 l-5.2 5.2`} width={1.2} opacity={0.5} />
        <Stroke d={`M${x - 2.6} 36 l5.2 5.2 M${x + 2.6} 36 l-5.2 5.2`} width={1.2} opacity={0.5} />
      </g>
    ))}
    {/* Rails and the sliding rod */}
    <Stroke d="M14 34 H34 M74 34 H106" width={1.7} opacity={0.75} />
    <Stroke d="M52 22 V46" width={3} />
    {/* Closed loop below the field, arrow showing the induced current */}
    <Stroke d="M30 52 V60 H86 V52" width={1.7} opacity={0.8} />
    <Arrow x1={44} y1={60} x2={72} y2={60} width={1.7} opacity={0.9} head={4.4} />
    <Dot x={52} y={34} r={2.4} />
  </>
)

/** 导轨双棒: two rails, two sliding bars closing the loop, opposing force arrows. */
const InductionDoubleBarArt = () => (
  <>
    <Stroke d="M14 16 H106 V52 H14 Z" width={1.4} opacity={0.5} dash="3 3" />
    {[24, 34, 44].map(x => (
      <g key={x}>
        <Stroke d={`M${x - 2.6} 24 l5.2 5.2 M${x + 2.6} 24 l-5.2 5.2`} width={1.2} opacity={0.5} />
        <Stroke d={`M${x - 2.6} 36 l5.2 5.2 M${x + 2.6} 36 l-5.2 5.2`} width={1.2} opacity={0.5} />
      </g>
    ))}
    {/* The two rails the bars slide on */}
    <Stroke d="M14 22 H106 M14 46 H106" width={1.8} opacity={0.8} />
    {/* Bar 1 (moving right) and bar 2 (at rest, about to be nudged) */}
    <Stroke d="M40 22 V46" width={3} />
    <Stroke d="M80 22 V46" width={3} />
    {/* Closed loop below the rails with the induced current */}
    <Stroke d="M40 46 V60 H80 V46" width={1.6} opacity={0.75} />
    <Arrow x1={50} y1={60} x2={70} y2={60} width={1.6} opacity={0.85} head={4.2} />
    {/* Opposing BIL forces: braking bar 1, dragging bar 2 along */}
    <Arrow x1={40} y1={14} x2={28} y2={14} width={1.6} opacity={0.8} head={4.2} />
    <Arrow x1={80} y1={14} x2={92} y2={14} width={1.6} opacity={0.8} head={4.2} />
    <Dot x={40} y={34} r={2.2} />
    <Dot x={80} y={34} r={2.2} />
  </>
)

/** 磁通量变化: a coil inside the field box with the growing flux arrows. */
const InductionCoilArt = () => (
  <>
    <Stroke d="M14 16 H106 V52 H14 Z" width={1.4} opacity={0.5} dash="3 3" />
    {[26, 40, 54, 68, 82, 96].map(x => (
      <Stroke key={x} d={`M${x - 2.2} 30 l4.4 4.4 M${x + 2.2} 30 l-4.4 4.4`} width={1.1} opacity={0.45} />
    ))}
    {/* The coil, edge-on: stacked arcs like wound wire */}
    {[0, 1, 2].map(i => (
      <ellipse key={i} cx={60} cy={40 - i * 5} rx={13} ry={5} fill="none" stroke="currentColor" strokeWidth={2} opacity={0.95 - i * 0.18} />
    ))}
    {/* Changing-flux arrows entering the box from above */}
    <Arrow x1={44} y1={8} x2={44} y2={20} width={1.6} opacity={0.7} head={4.2} />
    <Arrow x1={60} y1={8} x2={60} y2={20} width={1.6} opacity={0.7} head={4.2} />
    <Arrow x1={76} y1={8} x2={76} y2={20} width={1.6} opacity={0.7} head={4.2} />
  </>
)

/* --------------------------------------------------------------------- wave -- */

/** 绳上的简谐横波: a sinusoid over its equilibrium, one particle plumbed to the line. */
const WaveTravellingArt = () => (
  <>
    <Stroke d="M10 36 H110" width={1.3} opacity={0.4} dash="3 3" />
    <Stroke d="M10 36 C18 12 26 12 34 36 S50 60 58 36 S74 12 82 36 S98 60 106 36" width={2.2} />
    {/* The marked particle and its plumb line down to equilibrium */}
    <Stroke d="M46 36 V22" width={1.3} opacity={0.6} dash="2 2" />
    <Dot x={46} y={22} r={3} />
    {/* Direction of travel and one wavelength */}
    <Arrow x1={88} y1={10} x2={104} y2={10} width={1.6} opacity={0.75} head={4.2} />
    <Stroke d="M34 60 H82" width={1.4} opacity={0.6} />
    <Stroke d="M34 57 V63 M82 57 V63" width={1.4} opacity={0.6} />
  </>
)

/** 双源干涉: crests spreading from two sources, meeting at the observation point. */
const WaveInterferenceArt = () => (
  <>
    {[14, 26, 38].map(r => (
      <Stroke key={`l${r}`} d={`M${40 - r} 56 A${r} ${r} 0 0 1 ${40 + r} 56`} width={1.4} opacity={0.75 - r / 90} />
    ))}
    {[14, 26, 38].map(r => (
      <Stroke key={`r${r}`} d={`M${80 - r} 56 A${r} ${r} 0 0 1 ${80 + r} 56`} width={1.4} opacity={0.75 - r / 90} />
    ))}
    <Dot x={40} y={56} r={3} />
    <Dot x={80} y={56} r={3} />
    <Stroke d="M40 56 L60 22 L80 56" width={1.2} opacity={0.5} dash="2 3" />
    <circle cx={60} cy={22} r={4.2} fill="none" stroke="currentColor" strokeWidth={2} />
  </>
)

/** 弦驻波: two loops between clamped ends, inside their dashed envelope. */
const WaveStandingArt = () => (
  <>
    <Stroke d="M14 14 V58 M106 14 V58" width={2.2} opacity={0.75} />
    <Stroke d="M14 36 H106" width={1.3} opacity={0.4} dash="3 3" />
    <Stroke d="M14 36 C26 12 48 12 60 36 S94 60 106 36" width={2.2} />
    <Stroke d="M14 36 C26 60 48 60 60 36 S94 12 106 36" width={1.4} opacity={0.5} dash="3 3" />
    {/* Nodes: hollow rings; antinodes: filled dots */}
    <circle cx={60} cy={36} r={3.2} fill="#fff" stroke="currentColor" strokeWidth={1.6} />
    <Dot x={37} y={18} r={2.6} />
    <Dot x={83} y={54} r={2.6} />
  </>
)

/** 纵波: compressions and rarefactions travelling along a column. */
const WaveLongitudinalArt = () => (
  <>
    <Stroke d="M14 36 H106" width={1.3} opacity={0.4} dash="3 3" />
    {[
      18, 25, 31, 36, 40, 44, 49, 55, 62, 70, 78, 86, 94, 102,
    ].map((x, index) => (
      <Stroke key={x} d={`M${x} 22 V50`} width={index % 4 === 2 ? 2.2 : 1.4} opacity={index % 4 === 2 ? 0.85 : 0.55} />
    ))}
    <Arrow x1={92} y1={12} x2={106} y2={12} width={1.6} opacity={0.75} head={4.2} />
  </>
)

/** 反射与折射: one interface, three rays meeting at the incidence point. */
const WaveBoundaryArt = () => (
  <>
    <Stroke d="M12 42 H108" width={1.8} opacity={0.7} />
    <Stroke d="M12 42 H108" width={1.2} opacity={0.35} dash="3 3" />
    <Stroke d="M60 42 L36 14" width={1.8} />
    <Stroke d="M60 42 L86 14" width={1.5} opacity={0.7} dash="4 3" />
    <Stroke d="M60 42 L34 68" width={1.8} opacity={0.85} />
    <Dot x={60} y={42} r={3} />
    <Stroke d="M60 30 V42" width={1.2} opacity={0.45} dash="2 2" />
  </>
)

/** 单缝衍射: plane wavefronts squeezing through one slit, circular beyond. */
const WaveDiffractionArt = () => (
  <>
    <Stroke d="M38 12 V32 M38 52 V72" width={2.4} opacity={0.8} />
    {[48, 58, 68].map(x => (
      <Stroke key={x} d={`M${x} 20 V64`} width={1.4} opacity={0.5} />
    ))}
    {[10, 20, 30].map(r => (
      <Stroke key={r} d={`M38 42 A${r} ${r} 0 0 1 38 ${42 + r}`} width={1.4} opacity={0.75 - r / 60} />
    ))}
    <Arrow x1={14} y1={42} x2={28} y2={42} width={1.6} opacity={0.7} head={4} />
  </>
)

/** 多普勒: a moving source whose fronts crowd ahead and stretch behind. */
const WaveDopplerArt = () => (
  <>
    <Stroke d="M12 36 H108" width={1.3} opacity={0.4} dash="3 3" />
    {[9, 18, 27].map(r => (
      <Stroke key={`ahead${r}`} d={`M74 36 A${r} ${r} 0 0 1 74 ${36 + r}`} width={1.5} opacity={0.8 - r / 45} />
    ))}
    {[14, 28].map(r => (
      <Stroke key={`behind${r}`} d={`M74 36 A${r} ${r} 0 0 1 74 ${36 - r}`} width={1.4} opacity={0.6 - r / 70} />
    ))}
    <Dot x={74} y={36} r={3.4} />
    <Arrow x1={74} y1={20} x2={94} y2={20} width={1.7} opacity={0.8} head={4.4} />
  </>
)

/** 光电效应: photons strike a metal plate and knock out an electron. */
const PhotoelectricArt = () => (
  <>
    <Stroke d="M78 12 V72" width={3.4} opacity={0.85} />
    {[18, 32, 46].map(y => (
      <g key={y}>
        <Stroke d={`M18 ${y - 6} L46 ${y}`} width={1.6} opacity={0.75} dash="6 4" />
        <Arrow x1={40} y1={y - 1} x2={48} y2={y} width={1.5} opacity={0.75} head={3.8} />
        <text x={12} y={y + 4} fontSize={9} opacity={0.7} fill="currentColor" stroke="none">
          hν
        </text>
      </g>
    ))}
    <Stroke d="M78 40 L108 26" width={1.7} opacity={0.85} />
    <Dot x={108} y={26} r={3.2} />
    <text x={96} y={20} fontSize={9} opacity={0.7} fill="currentColor" stroke="none">
      e⁻
    </text>
  </>
)

/* ----------------------------------------------------------------- fallbacks -- */

/** A custom or agent-built scene: the lab flask crossed by an orbit. */
/* -------------------------------------------------------- current-magnetic -- */

/**
 * 通电直导线周围的磁场: the conductor end-on inside the rings it makes.
 *
 * End-on because that is the only way a flat glyph can show a field that
 * circles the wire — the ⊙ at the centre is the current coming out of the page,
 * and the arrowheads all run the same way round, which is 安培定则 drawn.
 */
const StraightWireFieldArt = () => (
  <>
    {[11, 21, 31].map((radius, index) => (
      <g key={radius}>
        <Stroke
          d={`M${60 - radius} 34 a${radius} ${radius} 0 1 0 ${2 * radius} 0 a${radius} ${radius} 0 1 0 ${-2 * radius} 0`}
          width={index === 1 ? 1.9 : 1.5}
          opacity={index === 1 ? 0.9 : 0.5}
        />
        {/* Counter-clockwise on the page: at the top of a ring that runs left. */}
        <Arrow
          x1={60 + radius * 0.34}
          y1={34 - radius * 0.94}
          x2={60 - radius * 0.34}
          y2={34 - radius * 0.94}
          width={1.3}
          opacity={0.8}
          head={3.8}
        />
      </g>
    ))}
    {/* The conductor, and the probe the reading is taken at, on its ray. */}
    <Stroke d="M54 34 a6 6 0 1 0 12 0 a6 6 0 1 0 -12 0" width={2.2} />
    <Dot x={60} y={34} r={2.3} />
    <Stroke d="M60 34 L75 19" width={1.3} opacity={0.55} dash="3 3" />
    <Dot x={75} y={19} r={2.2} opacity={0.9} />
  </>
)

/**
 * 通电螺线管内部的磁场: a coil with the field straight through it and the same
 * field closing outside — the two dashed curves are the return path, which is
 * what makes it one field rather than two.
 */
const SolenoidFieldArt = () => (
  <>
    {Array.from({ length: 9 }, (_, index) => 21 + index * 9.5).map(x => (
      <Stroke
        key={x}
        d={`M${x - 3.2} 34 a3.2 12.5 0 1 0 6.4 0 a3.2 12.5 0 1 0 -6.4 0`}
        width={1.9}
        opacity={0.9}
      />
    ))}
    <Stroke d="M6 34 H114" width={1.7} opacity={0.85} />
    <Arrow x1={62} y1={34} x2={98} y2={34} width={1.7} opacity={0.95} head={4.6} />
    <Stroke d="M28 30 C28 12 92 12 92 30" width={1.4} opacity={0.5} dash="4 3" />
    <Stroke d="M28 38 C28 56 92 56 92 38" width={1.4} opacity={0.5} dash="4 3" />
  </>
)

/**
 * 电磁铁：a coil with an iron bar through it and the block it holds.
 *
 * The bar protrudes past the winding and the block sits against the pole it
 * makes — the two things that tell this rig apart from the bare coil beside it
 * on the shelf.
 */
const ElectromagnetArt = () => (
  <>
    {Array.from({ length: 8 }, (_, index) => 22 + index * 8.6).map(x => (
      <Stroke
        key={x}
        d={`M${x - 2.8} 34 a2.8 11 0 1 0 5.6 0 a2.8 11 0 1 0 -5.6 0`}
        width={1.8}
        opacity={0.85}
      />
    ))}
    {/* The core, drawn as a bar through the winding and out both ends. */}
    <Stroke d="M8 34 H104" width={6} opacity={0.32} />
    {/* The armature, held on the north pole, with the pull drawn across it. */}
    <Stroke d="M104 26 h9 v16 h-9 z" width={2.2} />
    <Arrow x1={116} y1={34} x2={104} y2={34} width={1.8} opacity={0.95} head={4.6} />
  </>
)

/**
 * 电动机：a coil hanging in a field, with the couple drawn on its two sides.
 *
 * The field runs across the frame and the two force arrows run the other way —
 * equal, opposite, and one on each side of the axis, which is what a couple is.
 */
const MotorArt = () => (
  <>
    {[18, 34, 50].map(y => (
      <g key={y}>
        <Stroke d={`M6 ${y} H114`} width={1.4} opacity={0.4} dash="5 4" />
        <Arrow x1={96} y1={y} x2={110} y2={y} width={1.5} opacity={0.7} head={4} />
      </g>
    ))}
    <Stroke d="M40 22 H84 V50 H40 Z" width={2.4} opacity={0.95} />
    <Arrow x1={40} y1={22} x2={40} y2={8} width={1.8} opacity={0.9} head={4.4} />
    <Arrow x1={84} y1={50} x2={84} y2={64} width={1.8} opacity={0.9} head={4.4} />
    <Dot x={62} y={36} r={2.4} opacity={0.8} />
  </>
)

/**
 * 机械能：a cart at the top of a ramp, with the height it will fall drawn as a
 * dotted drop, and the ledger bar it feeds.
 */
const MechanicalEnergyArt = () => (
  <>
    <Stroke d="M12 56 H108 L108 20 Z" width={2} opacity={0.6} />
    <rect
      x={78}
      y={17}
      width={15}
      height={15}
      rx={2.4}
      transform="rotate(-27 85.5 24.5)"
      fill="currentColor"
      fillOpacity={0.14}
      stroke="currentColor"
      strokeWidth={2}
    />
    {/* The drop: what mgh is measured against. */}
    <Stroke d="M92 26 V56" dash="1 5" width={1.6} opacity={0.5} />
    {/* The ledger: one bar, still full. */}
    <Stroke d="M14 62 H46 V68 H14 Z" width={1.4} opacity={0.45} />
  </>
)

/**
 * 机械能的损失：the same rig on a rough surface, with the heat rising off it.
 */
const RampFrictionArt = () => (
  <>
    <Stroke d="M12 56 H108 L108 20 Z" width={2} opacity={0.6} />
    {[30, 44, 58, 72, 86].map(x => (
      <Stroke key={x} d={`M${x} 60 l5 -6`} width={1.3} opacity={0.25} />
    ))}
    <rect
      x={70}
      y={22}
      width={15}
      height={15}
      rx={2.4}
      transform="rotate(-27 77.5 29.5)"
      fill="currentColor"
      fillOpacity={0.14}
      stroke="currentColor"
      strokeWidth={2}
    />
    {/* The heat the friction made, rising behind the cart. */}
    <Stroke d="M52 40 c3 -5 -3 -8 0 -13" width={1.6} opacity={0.5} />
    <Stroke d="M62 44 c3 -5 -3 -8 0 -13" width={1.6} opacity={0.38} />
    <Stroke d="M92 30 V56" dash="1 5" width={1.6} opacity={0.5} />
  </>
)

/**
 * 小孔成像：the object, the card with its hole, and the inverted image — with the
 * two rays crossing AT the hole, which is the whole reason the image is upside
 * down.
 */
const PinholeArt = () => (
  <>
    {/* The object: an arrow standing up. */}
    <Stroke d="M14 56 V26" width={2.6} />
    <Stroke d="M9 32 L14 25 L19 32" width={2.2} />
    {/* The card, with the hole as the gap in it. */}
    <Stroke d="M46 14 V30 M46 38 V54" width={3.4} />
    {/* The two rays, crossing at the hole. */}
    <Stroke d="M14 26 L46 34 L78 46" width={1.3} opacity={0.65} />
    <Stroke d="M14 56 L46 34 L78 22" width={1.3} opacity={0.65} />
    {/* The image: the same arrow, upside down, on the screen. */}
    <Stroke d="M78 22 V46" width={2.6} />
    <Stroke d="M73 40 L78 47 L83 40" width={2.2} />
    <Stroke d="M88 14 V54" width={2.2} opacity={0.5} />
  </>
)

/**
 * 全反射：a ray arriving at a boundary and going back — with the refracted branch
 * drawn faintly where it would have been, because its absence is the point.
 */
const TotalReflectionArt = () => (
  <>
    <Stroke d="M6 34 H114" width={2.6} />
    <Stroke d="M60 8 V60" dash="4 4" width={1.3} opacity={0.45} />
    {/* The incoming ray, and the ray that comes back. */}
    <Stroke d="M28 12 L60 34" width={2} />
    <Stroke d="M60 34 L92 12" width={2} />
    {/* Where refraction would have gone, faint: the thing that is not there. */}
    <Stroke d="M60 34 L78 58" dash="2 5" width={1.4} opacity={0.35} />
  </>
)

/**
 * 短路：the loop with the load taken out — battery, switch, meter, and nothing
 * between them.
 */
const ShortCircuitArt = () => (
  <>
    <Stroke d="M22 22 H98 V52 H22 Z" width={2.2} />
    {/* The battery, and the switch that closes the loop with no load in it. */}
    <Stroke d="M42 22 V16 M46 22 V12 M50 22 V16" width={2.6} />
    <Stroke d="M74 22 L84 14" width={2.2} />
    {/* The meter, pinned. */}
    <Stroke d="M46 52 a7 7 0 1 0 14 0 a7 7 0 1 0 -14 0" width={2} />
    <Stroke d="M53 52 L58 46" width={2} />
  </>
)

/**
 * 水的沸腾：a beaker on a heat source with steam coming off it — the flat part of
 * the curve is the steam, not the thermometer.
 */
const BoilingWaterArt = () => (
  <>
    <Stroke d="M34 22 V50 H86 V22" width={2.6} />
    <Stroke d="M34 30 H86" width={2.6} opacity={0.55} />
    {/* The water, and the steam rising off it. */}
    <Stroke d="M36 40 H84 V50 H36 Z" width={1.6} opacity={0.45} />
    <Stroke d="M46 34 c3 -5 -3 -8 0 -13" width={1.6} opacity={0.5} />
    <Stroke d="M60 30 c3 -5 -3 -8 0 -13" width={1.6} opacity={0.42} />
    <Stroke d="M74 34 c3 -5 -3 -8 0 -13" width={1.6} opacity={0.34} />
    {/* The heat source under it. */}
    <Stroke d="M40 56 H80" width={2.4} opacity={0.7} />
  </>
)

/**
 * 万有引力与向心力：a body on a circular orbit, with the two vectors that make it
 * one — the velocity along the tangent and the force straight at the centre.
 */
const CircularOrbitArt = () => (
  <>
    <circle cx={60} cy={34} r={21} fill="none" stroke="currentColor" strokeWidth={1.4} strokeDasharray="1 5" opacity={0.5} />
    <Dot x={60} y={34} r={6} opacity={0.9} />
    {/* The satellite, and the two vectors that keep it there. */}
    <Dot x={81} y={34} r={3.4} />
    <Arrow x1={81} y1={34} x2={81} y2={14} width={2} opacity={0.85} head={4.4} />
    <Stroke d="M60 34 H81" width={1.3} opacity={0.4} />
    <Arrow x1={81} y1={34} x2={62} y2={34} width={1.6} opacity={0.6} head={4} />
  </>
)

/**
 * 变压器：two windings on one core — the core is the whole point, since it is
 * what makes the two coils one machine.
 */
const TransformerArt = () => (
  <>
    {/* The core, and the two windings sitting on it. */}
    <Stroke d="M14 34 H106" width={5} opacity={0.3} />
    {Array.from({ length: 7 }, (_, index) => 24 + index * 6).map(x => (
      <Stroke key={`p${x}`} d={`M${x} 22 a3 12 0 1 0 6 0 a3 12 0 1 0 -6 0`} width={2} opacity={0.9} />
    ))}
    {Array.from({ length: 4 }, (_, index) => 76 + index * 6).map(x => (
      <Stroke key={`s${x}`} d={`M${x} 22 a3 12 0 1 0 6 0 a3 12 0 1 0 -6 0`} width={2} opacity={0.9} />
    ))}
  </>
)

/**
 * 温度计：a tube with a bulb and a column, and the two fixed points marked on the
 * glass — which is where the scale comes from.
 */
const ThermometerArt = () => (
  <>
    {/* The tube, closed at the top, and the bulb below it. */}
    <Stroke d="M54 12 V52" width={2.4} />
    <Stroke d="M66 12 V52" width={2.4} />
    <Stroke d="M54 12 a6 6 0 0 1 12 0" width={2.4} />
    <Dot x={60} y={56} r={7} opacity={0.85} />
    {/* The column standing in it. */}
    <Stroke d="M60 30 V50" width={3.4} />
    {/* The two fixed points, ruled across the glass. */}
    <Stroke d="M66 34 H88" width={1.6} opacity={0.7} />
    <Stroke d="M66 22 H88" width={1.6} opacity={0.7} />
  </>
)

/**
 * 噪声：a source, its spreading wavefronts, and a barrier standing in the way —
 * two different ways of getting quieter, on one figure.
 */
const NoiseArt = () => (
  <>
    {/* The source and its wavefronts. */}
    <Dot x={22} y={34} r={4} />
    {[10, 17, 24].map(radius => (
      <circle
        key={radius}
        cx={22}
        cy={34}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        opacity={0.55 - radius * 0.008}
      />
    ))}
    {/* The barrier, between the source and the listener. */}
    <Stroke d="M64 18 V50" width={3.6} />
    {/* The listener, past it. */}
    <Dot x={98} y={34} r={3.4} opacity={0.85} />
  </>
)

const LabSceneArt = () => (  <>
  <Stroke d="M52 14 h16 M55 14 v10 L41 47 a5 5 0 0 0 4.6 7 h28.8 a5 5 0 0 0 4.6 -7 L65 24 v-10" width={2.2} />
  <Stroke d="M46 40 h28" width={1.7} opacity={0.5} />
  <ellipse cx={60} cy={36} rx={34} ry={12} fill="none" stroke="currentColor" strokeWidth={1.4} strokeDasharray="1 5" opacity={0.55} transform="rotate(-14 60 36)" />
  <Dot x={88} y={26} r={2.6} />
</>
)

/** 动态平衡：斜面与挡板转动（光滑球 + 斜面 + 可转动挡板） */
const DynamicEqBaffleArt = () => (
  <>
    <Stroke d="M16 54 H104" width={2} opacity={0.45} />
    <Stroke d="M22 22 L76 54" width={2.5} />
    <Stroke d="M76 54 L86 18" width={2.4} />
    <Stroke d="M76 54 L96 34" width={1.5} dash="3 3" opacity={0.55} />
    <Dot x={62} y={34} r={9} opacity={0.85} />
    <Stroke d="M62 34 L73 20" width={1.6} opacity={0.75} />
    <Stroke d="M62 34 L48 30" width={1.6} opacity={0.75} />
  </>
)

/** 动态平衡：轻绳拉球转动（定绳 OA + 旋转拉力 F + 重物） */
const DynamicEqRopeRotateArt = () => (
  <>
    <Stroke d="M24 12 H96" width={2.2} opacity={0.55} />
    <Stroke d="M40 12 L60 38" width={2.2} />
    <Stroke d="M60 38 L92 38" width={2.2} />
    <Stroke d="M60 38 L86 20" width={1.5} dash="3 3" opacity={0.6} />
    <Stroke d="M60 38 V54" width={1.8} />
    <Dot x={60} y={56} r={5.5} opacity={0.9} />
    <Dot x={60} y={38} r={2.8} />
  </>
)

/** 动态平衡：晾衣绳活结模型（双杆 + 滑动右端 + 光滑挂钩） */
const DynamicEqLiveKnotArt = () => (
  <>
    <Stroke d="M26 12 V58" width={2.6} />
    <Stroke d="M94 12 V58" width={2.6} />
    <Stroke d="M26 26 L58 42 L94 20" width={2.2} />
    <Dot x={58} y={42} r={3.6} />
    <Stroke d="M58 45 V55" width={1.8} />
    <Dot x={58} y={57} r={4.5} opacity={0.9} />
    <Stroke d="M94 16 V32" width={1.4} dash="2 2" opacity={0.6} />
  </>
)

/** 动态平衡：半球相似三角形（光滑半球 + 顶滑轮 A + 金色相似三角形） */
const DynamicEqSimilarArt = () => (
  <>
    <Stroke d="M22 54 H98" width={2} opacity={0.45} />
    <Stroke d="M32 54 A28 28 0 0 1 88 54" width={2.2} />
    <Stroke d="M60 54 V14" width={1.6} dash="3 3" opacity={0.65} />
    <Dot x={60} y={14} r={3.2} />
    <Stroke d="M60 14 L82 36 L60 54" width={2} />
    <Dot x={82} y={36} r={5} opacity={0.9} />
  </>
)

/** 动态平衡：恒角双绳辅助圆（外接圆 + 闭合力三角形） */
const DynamicEqAuxCircleArt = () => (
  <>
    <circle cx={60} cy={34} r={22} fill="none" stroke="currentColor" strokeWidth={1.6} strokeDasharray="3 3" opacity={0.6} />
    <Stroke d="M60 12 V56" width={2.4} />
    <Stroke d="M60 12 L80 28 L60 56" width={2.1} />
    <Dot x={80} y={28} r={3.6} />
    <Dot x={60} y={12} r={2.4} />
    <Dot x={60} y={56} r={2.4} />
  </>
)

/** A question-sourced scene: the sheet with a worked trajectory. */
const QuestionSceneArt = () => (
  <>
    <Stroke d="M42 12 h26 l12 12 v32 h-38 z" width={2} opacity={0.85} />
    <Stroke d="M68 12 v12 h12" width={2} opacity={0.85} />
    <Stroke d="M49 34 h22 M49 41 h14" width={1.7} opacity={0.45} />
    <Stroke d="M49 50 C55 44 63 44 71 49" width={1.7} opacity={0.7} dash="1 4" />
  </>
)

/* ------------------------------------------------------------------ registry -- */

/** Scene art for every experiment template, keyed by template id. */
export const TEMPLATE_ART: Readonly<Record<string, () => ReactElement>> = {
  'uniform-linear': UniformLinearArt,
  'uniform-acceleration': UniformAccelerationArt,
  'projectile-horizontal': ProjectileHorizontalArt,
  'projectile-oblique': ProjectileObliqueArt,
  'newton-second-law': NewtonLawArt,
  incline: InclineArt,
  'point-charge': PointChargeArt,
  'multi-point-charge': MultiPointChargeArt,
  'uniform-electric': UniformElectricArt,
  'parallel-plate': ParallelPlateArt,
  'magnetic-circular': MagneticCircularArt,
  'velocity-selector': VelocitySelectorArt,
  'mass-spectrometer': MassSpectrometerArt,
  'composite-eb': CompositeEBArt,
  'composite-ebg': CompositeEBGArt,
  'multi-region-field': MultiRegionArt,
  cyclotron: CyclotronArt,
  'series-circuit': SeriesCircuitArt,
  'parallel-circuit': ParallelCircuitArt,
  'mixed-circuit': MixedCircuitArt,
  'rheostat-circuit': RheostatCircuitArt,
  'emf-measurement': EmfMeasurementArt,
  'average-speed': AverageSpeedArt,
  'va-resistance': VaResistanceArt,
  'bulb-power': BulbPowerArt,
  'lever-balance': LeverBalanceArt,
  'collision-elastic': CollisionElasticArt,
  'collision-inelastic': CollisionInelasticArt,
  'collision-perfectly-inelastic': CollisionPerfectlyInelasticArt,
  buoyancy: BuoyancyArt,
  'solid-pressure': SolidPressureArt,
  'liquid-pressure': LiquidPressureArt,
  'atmospheric-pressure': AtmosphericPressureArt,
  'straight-wire-field': StraightWireFieldArt,
  'solenoid-field': SolenoidFieldArt,
  electromagnet: ElectromagnetArt,
  motor: MotorArt,
  'mechanical-energy': MechanicalEnergyArt,
  pinhole: PinholeArt,
  'short-circuit': ShortCircuitArt,
  'boiling-water': BoilingWaterArt,
  'circular-orbit': CircularOrbitArt,
  transformer: TransformerArt,
  thermometer: ThermometerArt,
  noise: NoiseArt,
  'total-reflection': TotalReflectionArt,
  'ramp-friction': RampFrictionArt,
  'plane-mirror': PlaneMirrorArt,
  'convex-lens': ConvexLensArt,
  'concave-mirror': ConcaveMirrorArt,
  'convex-mirror': ConvexMirrorArt,
  'echo-ranging': EchoRangingArt,
  'crystal-melting': CrystalMeltingArt,
  'heat-capacity-comparison': HeatCapacityArt,
  'induction-bar-motion': InductionBarArt,
  'induction-flux-change': InductionCoilArt,
  'induction-double-bar-momentum': InductionDoubleBarArt,
  'induction-double-bar-force': InductionDoubleBarArt,
  'wave-travelling': WaveTravellingArt,
  'wave-interference': WaveInterferenceArt,
  'wave-standing': WaveStandingArt,
  'wave-longitudinal': WaveLongitudinalArt,
  'wave-reflection-refraction': WaveBoundaryArt,
  'wave-diffraction': WaveDiffractionArt,
  'wave-doppler': WaveDopplerArt,
  'photoelectric-effect': PhotoelectricArt,
  'vt-area': VtAreaArt,
  'force-composition': ForceCompositionArt,
  'concurrent-equilibrium': ConcurrentEquilibriumArt,
  'dynamic-eq-baffle': DynamicEqBaffleArt,
  'dynamic-eq-rope-rotate': DynamicEqRopeRotateArt,
  'dynamic-eq-live-knot': DynamicEqLiveKnotArt,
  'dynamic-eq-similar-triangle': DynamicEqSimilarArt,
  'dynamic-eq-aux-circle': DynamicEqAuxCircleArt,
  'apparent-weight': ApparentWeightArt,
  'chase-meeting': ChaseMeetingArt,
  'hooke-law': HookeLawArt,
  'spring-oscillator': SpringOscillatorArt,
  'simple-pendulum': PendulumArt,
  'friction-static': FrictionStaticArt,
  'friction-mu': FrictionStaticArt,
}

/* Scene ids are stamped as `${base}-${time}-${serial}` by the template registry;
   the trailing dash keeps `composite-eb-…` from matching composite-ebg. */
const SCENE_ID_BASES: readonly (readonly [templateId: string, base: string])[] = [
  ['uniform-linear', 'mechanics-uniform-linear'],
  ['uniform-acceleration', 'mechanics-uniform-acceleration'],
  ['projectile-horizontal', 'mechanics-projectile-horizontal'],
  ['projectile-oblique', 'mechanics-projectile-oblique'],
  ['newton-second-law', 'mechanics-newton-second-law'],
  ['incline', 'mechanics-incline'],
  ['lever-balance', 'mechanics-lever-balance'],
  ['collision-elastic', 'collision-elastic'],
  ['collision-inelastic', 'collision-inelastic'],
  ['collision-perfectly-inelastic', 'collision-perfectly-inelastic'],
  ['point-charge', 'electric-point-charge'],
  ['multi-point-charge', 'electric-multi-point-charge'],
  ['uniform-electric', 'electric-uniform-particle'],
  ['parallel-plate', 'electric-parallel-plate'],
  ['magnetic-circular', 'magnetic-circular'],
  ['velocity-selector', 'composite-velocity-selector'],
  ['mass-spectrometer', 'composite-mass-spectrometer'],
  ['composite-eb', 'composite-eb'],
  ['composite-ebg', 'composite-ebg'],
  ['multi-region-field', 'composite-multi-region'],
  ['series-circuit', 'circuit-series'],
  ['parallel-circuit', 'circuit-parallel'],
  ['mixed-circuit', 'circuit-mixed'],
  ['rheostat-circuit', 'circuit-rheostat'],
  ['emf-measurement', 'circuit-emf'],
  ['average-speed', 'mechanics-average-speed'],
  ['va-resistance', 'circuit-va-resistance'],
  ['bulb-power', 'circuit-bulb-power'],
  ['plane-mirror', 'optics-plane-mirror'],
  ['convex-lens', 'optics-convex-lens'],
  ['concave-mirror', 'optics-concave-mirror'],
  ['convex-mirror', 'optics-convex-mirror'],
  ['echo-ranging', 'acoustics-echo-ranging'],
  ['buoyancy', 'fluid-buoyancy'],
  ['solid-pressure', 'fluid-solid-pressure'],
  ['liquid-pressure', 'fluid-liquid-pressure'],
  ['atmospheric-pressure', 'fluid-atmospheric-pressure'],
  ['straight-wire-field', 'magnetic-straight-wire'],
  ['solenoid-field', 'magnetic-solenoid'],
  ['electromagnet', 'magnetic-electromagnet'],
  ['motor', 'magnetic-motor'],
  ['mechanical-energy', 'mechanics-energy'],
  ['pinhole', 'optics-pinhole'],
  ['short-circuit', 'circuit-short'],
  ['boiling-water', 'thermal-boiling'],
  ['circular-orbit', 'mechanics-circular-orbit'],
  ['transformer', 'induction-transformer'],
  ['thermometer', 'thermal-thermometer'],
  ['noise', 'acoustics-noise'],
  ['total-reflection', 'optics-total-reflection'],
  ['ramp-friction', 'mechanics-ramp-friction'],
  ['crystal-melting', 'thermal-crystal-melting'],
  ['heat-capacity-comparison', 'thermal-heat-capacity'],
  ['induction-bar-motion', 'induction-bar-motion'],
  ['induction-flux-change', 'induction-flux-change'],
  ['induction-double-bar-momentum', 'induction-double-bar-momentum'],
  ['induction-double-bar-force', 'induction-double-bar-force'],
  ['wave-travelling', 'wave-travelling'],
  ['wave-interference', 'wave-interference'],
  ['wave-standing', 'wave-standing'],
  ['cyclotron', 'composite-cyclotron'],
  ['wave-longitudinal', 'wave-longitudinal'],
  ['wave-reflection-refraction', 'wave-reflection-refraction'],
  ['wave-diffraction', 'wave-diffraction'],
  ['wave-doppler', 'wave-doppler'],
  ['photoelectric-effect', 'modern-photoelectric'],
  ['vt-area', 'mechanics-vt-area'],
  ['force-composition', 'mechanics-force-composition'],
  ['concurrent-equilibrium', 'mechanics-concurrent-equilibrium'],
  ['dynamic-eq-baffle', 'mechanics-dynamic-eq-baffle'],
  ['dynamic-eq-rope-rotate', 'mechanics-dynamic-eq-rope-rotate'],
  ['dynamic-eq-live-knot', 'mechanics-dynamic-eq-live-knot'],
  ['dynamic-eq-similar-triangle', 'mechanics-dynamic-eq-similar-triangle'],
  ['dynamic-eq-aux-circle', 'mechanics-dynamic-eq-aux-circle'],
  ['apparent-weight', 'mechanics-apparent-weight'],
  ['chase-meeting', 'mechanics-chase-meeting'],
  ['hooke-law', 'mechanics-hooke-law'],
  ['spring-oscillator', 'mechanics-spring-oscillator'],
  ['simple-pendulum', 'mechanics-simple-pendulum'],
  ['friction-static', 'mechanics-friction-static'],
  ['friction-mu', 'mechanics-friction-mu'],
]

/** Recover the source template of a stored scene from its stamped scene id. */
export const artTemplateIdOfSceneId = (sceneId: string): string | undefined =>
  SCENE_ID_BASES.find(([, base]) => sceneId.startsWith(`${base}-`))?.[0]

export interface ExperimentArtProps {
  /** Template whose dedicated scene art to draw; unknown ids fall back. */
  readonly templateId?: string | undefined
  /** Distinguishes the fallback for scenes without a template. */
  readonly kind?: 'experiment' | 'question' | undefined
  /** `cover` crops into a wider banner box; `contain` (default) letterboxes. */
  readonly fit?: 'contain' | 'cover' | undefined
  readonly className?: string | undefined
}

/** Resolve which artwork a card shows; exported so tests can pin the mapping. */
export const resolveArtKey = (
  templateId: string | undefined,
  kind: 'experiment' | 'question' | undefined,
): string => {
  if (templateId !== undefined && TEMPLATE_ART[templateId] !== undefined) return templateId
  return kind === 'question' ? 'question' : 'lab'
}

/** Templates whose card art ships as a generated raster under
   * `public/physicsos/experiment-art/<id>.jpg`. Unlisted keys and load failures
   * fall back to the inline SVG below, so a missing file never blanks a card. */
const RASTER_ART: ReadonlySet<string> = new Set([
  'uniform-linear',
  'uniform-acceleration',
  'projectile-horizontal',
  'projectile-oblique',
  'newton-second-law',
  'incline',
  'vt-area',
  'force-composition',
  'concurrent-equilibrium',
  'apparent-weight',
  'chase-meeting',
  'hooke-law',
  'spring-oscillator',
  'simple-pendulum',
  'friction-static',
  'friction-mu',
  'point-charge',
  'multi-point-charge',
  'uniform-electric',
  'parallel-plate',
  'magnetic-circular',
  'velocity-selector',
  'mass-spectrometer',
  'composite-eb',
  'composite-ebg',
  'multi-region-field',
  'cyclotron',
  'question',
  'lab',
  'average-speed',
  'lever-balance',
  'collision-elastic',
  'collision-inelastic',
  'collision-perfectly-inelastic',
  'plane-mirror',
  'convex-lens',
  'concave-mirror',
  'convex-mirror',
  'crystal-melting',
  'heat-capacity-comparison',
  'buoyancy',
  'solid-pressure',
  'liquid-pressure',
  'atmospheric-pressure',
  'straight-wire-field',
  'solenoid-field',
  'electromagnet',
  'motor',
  'mechanical-energy',
  'ramp-friction',
  'pinhole',
  /* The five covers the image host was unreachable for, published 2026-09-22 —
     listed here only once the files exist, because RASTER_ART tells the card to
     fetch them and a missing file would be a broken image, not a fallback. */
  'total-reflection',
  'short-circuit',
  'boiling-water',
  'circular-orbit',
  'transformer',
  'thermometer',
  'noise',
  'wave-travelling',
  'wave-interference',
  'wave-standing',
  'series-circuit',
  'parallel-circuit',
  'mixed-circuit',
  'rheostat-circuit',
  'va-resistance',
  'bulb-power',
  'emf-measurement',
  'echo-ranging',
  'induction-bar-motion',
  'induction-double-bar-momentum',
  'induction-double-bar-force',
  'induction-flux-change',
  'wave-diffraction',
  'wave-doppler',
  'wave-longitudinal',
  'wave-reflection-refraction'])

/** The scene artwork itself: a generated plate when one exists, else a
   * transparent 120x68 stage painted in currentColor. */
export function ExperimentArt({ templateId, kind, fit = 'contain', className }: ExperimentArtProps) {
  const key = resolveArtKey(templateId, kind)
  const [rasterFailed, setRasterFailed] = useState(false)
  const Art = TEMPLATE_ART[key] ?? (key === 'question' ? QuestionSceneArt : LabSceneArt)
  if (RASTER_ART.has(key) && !rasterFailed) {
    return (
      <img
        src={`/physicsos/experiment-art/${key}.jpg`}
        alt=""
        loading="lazy"
        draggable={false}
        data-physicsos-art={key}
        aria-hidden="true"
        className={className}
        onError={() => { setRasterFailed(true) }}
      />
    )
  }
  return (
    <svg
      viewBox="0 0 120 68"
      preserveAspectRatio={fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'}
      className={className}
      data-physicsos-art={key}
      aria-hidden="true"
      focusable="false"
      xmlns="http://www.w3.org/2000/svg"
    >
      <Art />
    </svg>
  )
}
