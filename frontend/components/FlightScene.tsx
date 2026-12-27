import { Airliner } from "./Aircraft";

// Deterministic layout (no Math.random: identical on server and client render).
const PUFFS = Array.from({ length: 14 }, (_, i) => {
  const angle = (i * 137.5 * Math.PI) / 180; // golden-angle spread around the flight axis
  const radius = 140 + ((i * 53) % 160);
  return {
    x: `${Math.round(Math.cos(angle) * radius)}px`,
    y: `${Math.round(Math.sin(angle) * radius * 0.6 + 40)}px`,
    w: `${170 + ((i * 71) % 180)}px`,
    t: `${8 + (i % 4)}s`,
    d: `${-((i * 0.71) % 9).toFixed(2)}s`,
  };
});
const STREAKS = Array.from({ length: 10 }, (_, i) => ({
  a: `${(i * 36 + 12) % 360}deg`,
  t: `${1.1 + (i % 3) * 0.3}s`,
  d: `${-(i * 0.37).toFixed(2)}s`,
}));

/** A 3D fly-through: clouds rush from the horizon past the camera while the airliner banks. */
export function FlightScene({ className = "" }: { className?: string }) {
  return (
    <div className={`flight ${className}`} aria-hidden>
      <div className="flight-world">
        {STREAKS.map((s, i) => (
          <span key={`s${i}`} className="streak" style={{ "--a": s.a, "--t": s.t, "--d": s.d } as React.CSSProperties} />
        ))}
        {PUFFS.map((p, i) => (
          <span key={i} className="puff"
            style={{ "--x": p.x, "--y": p.y, "--w": p.w, "--t": p.t, "--d": p.d } as React.CSSProperties} />
        ))}
      </div>
      <div className="airliner"><Airliner /></div>
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-[#3b2546]/60 to-transparent" />
    </div>
  );
}
