// The product's mark is a raster file. Here the same orbital-lens shape (two interlocked orbits) is drawn as SVG.
export function PhysicsOSMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden="true" data-film-mark="">
      <defs>
        <linearGradient id="film-mark-a" x1="4" y1="28" x2="28" y2="4" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#1ec8f7" /><stop offset="0.55" stopColor="#2f7bff" /><stop offset="1" stopColor="#2a5cf0" />
        </linearGradient>
        <linearGradient id="film-mark-b" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#2f86ff" /><stop offset="0.5" stopColor="#1f49d8" /><stop offset="1" stopColor="#173aa8" />
        </linearGradient>
      </defs>
      <g fill="none" strokeWidth="4.1" strokeLinecap="round">
        <ellipse cx="16" cy="16" rx="13.2" ry="6.9" transform="rotate(45 16 16)" stroke="url(#film-mark-b)" />
        <ellipse cx="16" cy="16" rx="13.2" ry="6.9" transform="rotate(-45 16 16)" stroke="url(#film-mark-a)" />
        {/* the first orbit passes back over the second on one side: the interlock */}
        <path d="M 22.7 13.1 A 13.2 6.9 45 0 1 25.33 25.33" stroke="url(#film-mark-b)" />
      </g>
    </svg>
  )
}
