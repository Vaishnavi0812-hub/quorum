"use client";

import { Glyph } from "@/components/Glyph";
import { Tilt } from "@/components/Tilt";

const FORKS = [
  { label: "universe A · gpt-oss", fp: "00a5c3d4e5f60718", kind: "agree", z: 0 },
  { label: "universe B · qwen", fp: "01507d6c5b4a3921", kind: "dissent", z: 70 },
  { label: "universe C · nemotron", fp: "00a5c3d4e5f60718", kind: "agree", z: 140 },
] as const;

/**
 * Three sandboxed "universes" of the same ticket, stacked in CSS 3D.
 * Two converge on the same state change (same glyph), one diverges.
 * Pure CSS transforms: no WebGL, no canvas, no per-frame JavaScript.
 */
export function ForkScene() {
  return (
    <Tilt className="rounded-3xl" max={10}>
      <div className="scene relative h-[340px] w-[340px] select-none" aria-label="Three agents resolve the same ticket in separate sandboxes; two agree">
        <div className="scene-rig absolute left-[60px] top-[40px] h-[220px] w-[220px]">
          {FORKS.map((f, i) => (
            <div key={f.label} className={`fork-plane ${f.kind}`}
              style={{ ["--z" as string]: `${f.z}px`, ["--delay" as string]: `${i * -2}s` }}>
              <div className="absolute left-4 top-3 mono text-[10px] tracking-wide"
                style={{ color: f.kind === "agree" ? "var(--commit)" : "var(--danger)" }}>{f.label}</div>
              <div className="absolute inset-0 grid place-items-center">
                <Glyph fp={f.fp} size={84} />
              </div>
              <div className="absolute bottom-3 right-4 mono text-[10px] text-faint">Δ {f.fp.slice(0, 8)}</div>
            </div>
          ))}
        </div>
        <div className="absolute bottom-1 left-0 right-0 flex justify-center gap-4 text-[11px] mono">
          <span style={{ color: "var(--commit)" }}>● 2 of 3 agree</span>
          <span style={{ color: "var(--info)" }}>● invariants pass</span>
          <span style={{ color: "var(--agent)" }}>→ commit</span>
        </div>
      </div>
    </Tilt>
  );
}
