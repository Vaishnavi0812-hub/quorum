/** Aircraft artwork (pure SVG, no images). */

/** Top-down silhouette pointing right. Used for the logo, flight paths and the distant plane. */
export function PlaneIcon({ className = "", color = "currentColor" }: { className?: string; color?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden fill={color}>
      <rect x="3" y="11" width="18" height="2" rx="1" />
      <path d="M21 11.1c1.2.2 2 .5 2 .9s-.8.7-2 .9z" />
      <path d="M12.5 11 8.4 3.2h1.8L16.4 11zM12.5 13l-4.1 7.8h1.8l6.2-7.8z" />
      <path d="M5.6 11 3.6 7.4h1.3L7.6 11zM5.6 13l-2 3.6h1.3L7.6 13z" />
    </svg>
  );
}

/** A widebody airliner seen from behind, for the 3D fly-through. */
export function Airliner() {
  return (
    <svg viewBox="0 0 400 220" className="w-full h-auto overflow-visible" aria-hidden>
      <defs>
        <linearGradient id="wing" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e9eef9" />
          <stop offset="1" stopColor="#8a97b8" />
        </linearGradient>
        <radialGradient id="body" cx="0.42" cy="0.35" r="0.7">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.6" stopColor="#c9d3ea" />
          <stop offset="1" stopColor="#6b7899" />
        </radialGradient>
        <radialGradient id="nacelle" cx="0.4" cy="0.35" r="0.7">
          <stop offset="0" stopColor="#dfe6f6" />
          <stop offset="1" stopColor="#56627f" />
        </radialGradient>
        <radialGradient id="glow">
          <stop offset="0" stopColor="#fff4dc" />
          <stop offset="0.35" stopColor="var(--agent)" stopOpacity="0.9" />
          <stop offset="1" stopColor="var(--agent)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="trail" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="fin" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--agent)" />
          <stop offset="0.55" stopColor="#c7d1ea" />
        </linearGradient>
      </defs>

      {/* contrails streaming back towards the camera */}
      <path d="M116 150 L60 220 L100 220 L124 150 Z" fill="url(#trail)" />
      <path d="M284 150 L340 220 L300 220 L276 150 Z" fill="url(#trail)" />

      {/* horizontal stabilisers */}
      <path d="M192 78 L128 66 L127 72 L190 90 Z" fill="url(#wing)" />
      <path d="M208 78 L272 66 L273 72 L210 90 Z" fill="url(#wing)" />
      {/* vertical fin with an amber tip */}
      <path d="M195 86 L199 8 L207 10 L206 88 Z" fill="url(#fin)" />

      {/* wings with dihedral */}
      <path d="M180 116 L18 92 L16 101 L180 134 Z" fill="url(#wing)" />
      <path d="M220 116 L382 92 L384 101 L220 134 Z" fill="url(#wing)" />
      {/* winglets */}
      <path d="M18 92 L12 76 L16 76 L22 93 Z" fill="#c7d1ea" />
      <path d="M382 92 L388 76 L384 76 L378 93 Z" fill="#c7d1ea" />

      {/* fuselage cross-section and tail cone */}
      <circle cx="200" cy="114" r="28" fill="url(#body)" />
      <circle cx="200" cy="116" r="11" fill="#4b5675" opacity="0.55" />

      {/* engines with exhaust glow */}
      {[118, 282].map((x) => (
        <g key={x}>
          <ellipse cx={x} cy="142" rx="17" ry="15" fill="url(#nacelle)" />
          <circle cx={x} cy="143" r="9" fill="#1b2033" />
          <circle className="exhaust" cx={x} cy="143" r="15" fill="url(#glow)" />
        </g>
      ))}

      {/* navigation lights: red port, green starboard, white strobes */}
      <circle cx="14" cy="96" r="3.2" fill="#ff4d6d" className="nav-blink" />
      <circle cx="386" cy="96" r="3.2" fill="#39e6b0" className="nav-blink late" />
      <circle cx="14" cy="96" r="9" fill="#fff" className="strobe" opacity="0.8" />
      <circle cx="386" cy="96" r="9" fill="#fff" className="strobe" opacity="0.8" />
      <circle cx="203" cy="10" r="2.6" fill="#ff4d6d" className="nav-blink late" />
    </svg>
  );
}
