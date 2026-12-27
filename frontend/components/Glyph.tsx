"use client";

/**
 * A visual fingerprint of a proposed state change.
 * Identical canonical diffs have identical fingerprints and so render as
 * identical glyphs: consensus and divergence are visible at a glance.
 */
export const EMPTY_FINGERPRINT = "4f53cda18c2baa0c"; // sha256("[]")[:16], computed by quorum.store

export function hueOf(fp: string): number {
  return (parseInt(fp.slice(0, 4), 16) % 360);
}

export function Glyph({ fp, size = 40, dim = false }: { fp: string | null | undefined; size?: number; dim?: boolean }) {
  if (!fp) {
    return (
      <div style={{ width: size, height: size }}
        className="rounded-[10px] border border-dashed border-line-2 grid place-items-center text-faint text-[10px] mono">
        —
      </div>
    );
  }
  if (fp === EMPTY_FINGERPRINT) {
    return (
      <div style={{ width: size, height: size, opacity: dim ? 0.45 : 1 }}
        className="glyph-in rounded-[10px] border border-info/50 bg-info/10 grid place-items-center text-info mono"
        title="No state change">
        <span style={{ fontSize: size * 0.42 }}>∅</span>
      </div>
    );
  }
  const hue = hueOf(fp);
  const bits = fp.split("").flatMap((h) => parseInt(h, 16).toString(2).padStart(4, "0").split("").map(Number));
  const cells: boolean[] = [];
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) {
    const mc = c < 3 ? c : 4 - c; // mirrored, like a seal
    cells.push(bits[(r * 3 + mc + 7) % bits.length] === 1);
  }
  const fg = `hsl(${hue} 88% 66%)`;
  return (
    <div style={{ width: size, height: size, opacity: dim ? 0.45 : 1, background: `color-mix(in oklab, hsl(${hue} 45% 14%) 70%, var(--panel))`,
      borderColor: `hsl(${hue} 70% 40%)` }}
      className="glyph-in rounded-[10px] border p-[12%] grid grid-cols-5 gap-[6%]" title={`state change ${fp}`}>
      {cells.map((on, i) => (
        <div key={i} className="rounded-[2px]" style={{ background: on ? fg : "transparent" }} />
      ))}
    </div>
  );
}
