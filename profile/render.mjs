// Draws every profile card twice (light and dark) into profile/cards/ and writes README.md.
// Cards are animated with CSS keyframes only, because GitHub shows them as images.
import { readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import sharp from "sharp";
import * as simpleIcons from "simple-icons";
import subsetFont from "subset-font";

const here = new URL(".", import.meta.url);
const root = new URL("../", here);
const config = JSON.parse(await readFile(new URL("config.json", here), "utf8"));
const fontFile = await readFile(new URL("fonts/JetBrainsMono.woff2", here));

let data = null;
try {
  data = JSON.parse(await readFile(new URL("data/github.json", here), "utf8"));
} catch {
  console.log("render: no profile/data/github.json, so stats, languages and streak use sample data.");
}
const SAMPLE = !data;

// Style: squares (the default), constellation, blueprint, terminal, halftone, editorial or voxel. Set "style" in config.json, or pass
// --style=NAME (and --out=DIR to render a trial copy somewhere else without touching README.md).
const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => {
    const [k, ...v] = a.slice(2).split("=");
    return [k, v.join("=")];
  }),
);
const STYLES = ["squares", "constellation", "blueprint", "terminal", "halftone", "editorial", "voxel"];
const STYLE = args.style || config.style || "squares";
if (!STYLES.includes(STYLE)) throw new Error(`render: unknown style "${STYLE}". Use one of: ${STYLES.join(", ")}.`);

const FULL = 1280;
const HALF = 630;

/* ---------- colours ---------- */

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const toHex = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const mix = (a, b, t) => toHex(hex(a).map((v, i) => v + (hex(b)[i] - v) * t));

/** Seven shades from just above empty to full, along the configured square ramp. */
function ramp7(stops) {
  return Array.from({ length: 7 }, (_, k) => {
    const pos = ((k + 1) / 7) * (stops.length - 1);
    const i = Math.min(Math.floor(pos), stops.length - 2);
    return mix(stops[i], stops[i + 1], pos - i);
  });
}

const themes = Object.fromEntries(
  ["light", "dark"].map((mode) => {
    const c = STYLE === "squares" ? config.colors[mode] : config.styles?.[STYLE]?.[mode];
    if (!c) throw new Error(`render: config.json has no styles.${STYLE}.${mode} colours.`);
    return [mode, { mode, line: c.squares[3], grid: [mix(c.card, c.border, 0.45), c.border], ...c, empty: c.squares[0], full: c.squares[4], ramp: ramp7(c.squares) }];
  }),
);

/* ---------- small helpers ---------- */

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const r1 = (n) => Math.round(n * 10) / 10;
const CHAR = 0.6; // JetBrains Mono advance width, in ems.

function wrap(text, maxChars, maxLines = 99) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if ((line + " " + word).trim().length > maxChars) {
      lines.push(line);
      line = word;
    } else line = (line + " " + word).trim();
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/\s*\S*$/, "") + "…";
    return kept;
  }
  return lines;
}

function seeded(seed) {
  let s = seed % 2147483647 || 1;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

const fmtDate = (iso) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/* ---------- icons ---------- */

const iconBySlug = new Map(Object.values(simpleIcons).filter((i) => i && i.slug).map((i) => [i.slug, i]));

// Line icons for logos simple-icons doesn't have. 24x24, stroked.
const LINE_ICONS = {
  cloud: '<path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.4 4.3 4.3 0 0 0 7 18z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9M12 3c-2.6 2.6-3.8 5.6-3.8 9s1.2 6.4 3.8 9"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>',
  linkedin: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 10.5V17M8 7.2v.1M12 17v-6.5M12 13.2c0-1.6 1.1-2.7 2.5-2.7s2 1 2 2.6V17"/>',
  code: '<path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5"/>',
};

/** An icon drawn into a size x size box at (x, y). */
function icon(slug, x, y, size, color) {
  const s = size / 24;
  const si = iconBySlug.get(slug);
  const inner = si
    ? `<path d="${si.path}" fill="${color}"/>`
    : `<g fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${LINE_ICONS[slug] ?? LINE_ICONS.code}</g>`;
  return `<g transform="translate(${r1(x)} ${r1(y)}) scale(${r1(s * 100) / 100})">${inner}</g>`;
}

/* ---------- style primitives ---------- */

const dist = (a, b) => Math.hypot(...hex(a).map((v, i) => v - hex(b)[i]));
/** How strong a colour is on this card: 0 for the card itself, 1 for the fullest shade. */
const weight = (t, fill) => Math.max(0, Math.min(1, dist(fill, t.card) / (dist(t.full, t.card) || 1)));

/**
 * One unit of every graph, drawn in the current style: a rounded square, a star, a plotted cell,
 * a dithered terminal block, a halftone dot, a hairline square or a raised voxel.
 * `wt` overrides how strong the colour reads (dots use it for their size, voxels for their height).
 */
function unit(card, x, y, w, h, fill, { rx = 3, cls = "", wt, halo = false, grow = 0.74 } = {}) {
  const t = card.theme;
  const c = cls ? ` class="${cls}"` : "";
  const s = Math.min(w, h);
  const k = wt ?? weight(t, fill);
  const box = (X, Y, W, H, R, f) => `<rect x="${r1(X)}" y="${r1(Y)}" width="${r1(W)}" height="${r1(H)}" rx="${R}" fill="${f}"`;
  switch (STYLE) {
    case "constellation": {
      const cx = r1(x + w / 2), cy = r1(y + h / 2);
      const r = r1(Math.min(s * 0.56, Math.max(0.7, (s / 2) * (0.16 + grow * k))));
      const star = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"`;
      if (halo && k > 0.8) return `<g${c}><circle cx="${cx}" cy="${cy}" r="${r1(r * 2.1)}" fill="${fill}" opacity=".18"/>${star}/></g>`;
      return `${star}${c}/>`;
    }
    case "blueprint": {
      const sw = s < 10 ? 0.8 : 1.2;
      return box(x, y, w, h, Math.min(rx, 1.5), fill) + ` stroke="${k < 0.15 ? t.border : t.line}" stroke-width="${sw}" pathLength="100" stroke-dasharray="100"${c}/>`;
    }
    case "terminal": {
      // Monochrome phosphor: four dither densities, like ░ ▒ ▓ █. Empty cells are a faint dot.
      if (k < 0.12) {
        const d = s * 0.24;
        return box(x + w / 2 - d / 2, y + h / 2 - d / 2, d, d, 0, t.border) + `${c}/>`;
      }
      const lvl = k < 0.4 ? 1 : k < 0.65 ? 2 : k < 0.88 ? 3 : 4;
      return box(x, y, w, h, 0, lvl === 4 ? t.full : `url(#dith${lvl})`) + `${c}/>`;
    }
    case "halftone": {
      const r = r1(Math.min(s * 0.62, Math.max(0.5, (s / 2) * (0.08 + 1.04 * k * (grow / 0.74)))));
      return `<circle cx="${r1(x + w / 2)}" cy="${r1(y + h / 2)}" r="${r}" fill="${fill}"${c}/>`;
    }
    case "editorial": {
      const p = s * 0.14;
      return box(x + p, y + p, w - 2 * p, h - 2 * p, 0.5, fill) + `${c}/>`;
    }
    case "voxel": {
      // A raised block: the stronger the colour, the taller it stands. Faint cells lie flat.
      if (k < 0.15) return box(x, y, w, h, 1.5, fill) + `${c}/>`;
      const e = r1(s * 0.3 * (0.35 + 0.65 * k));
      const fx = r1(x), fy = r1(y + e), fw = r1(w - e), fh = r1(h - e);
      return (
        `<g${c}><path d="M${fx} ${fy}l${e} ${-e}h${fw}l${-e} ${e}z" fill="${mix(fill, "#ffffff", 0.3)}"/>` +
        `<path d="M${r1(fx + fw)} ${fy}l${e} ${-e}v${fh}l${-e} ${e}z" fill="${mix(fill, "#000000", 0.32)}"/>` +
        `<rect x="${fx}" y="${fy}" width="${fw}" height="${fh}" fill="${fill}"/></g>`
      );
    }
    default:
      return box(x, y, w, h, rx, fill) + `${c}/>`;
  }
}

/** A panel behind a logo or a label. `fallback` is the squares style's own fill attributes. */
function tile(card, x, y, w, h, rx, fallback, cls = "") {
  const t = card.theme;
  const geo = (R) => `x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="${R}"`;
  const c = cls ? ` class="${cls}"` : "";
  switch (STYLE) {
    case "constellation": return `<rect ${geo(rx)} fill="${t.squares[1]}" fill-opacity="${t.mode === "light" ? 0.16 : 0.22}" stroke="${t.border}"${c}/>`;
    case "blueprint": return `<rect ${geo(rx)} fill="${t.card}" stroke="${t.line}" stroke-opacity=".55"${c}/>`;
    case "terminal": return `<rect ${geo(2)} fill="${t.card}" stroke="${t.full}" stroke-opacity=".45" stroke-dasharray="4 3"${c}/>`;
    case "halftone": return `<rect ${geo(0)} fill="${t.card}" stroke="${t.muted}" stroke-width=".9"${c}/>`;
    case "editorial": return `<rect ${geo(0)} fill="none" stroke="${t.border}"${c}/>`;
    case "voxel":
      return `<rect x="${r1(x)}" y="${r1(y + 4)}" width="${r1(w)}" height="${r1(h)}" rx="${rx}" fill="${mix(t.squares[1], "#000000", 0.25)}" opacity=".45"/><rect ${geo(rx)} fill="${t.squares[0]}" stroke="${t.border}"${c}/>`;
    default: return `<rect ${geo(rx)} ${fallback}${c}/>`;
  }
}

/** The small mark before a heading or the location. */
function marker(card, x, y, size, color, rx = 3) {
  const t = card.theme;
  const cx = r1(x + size / 2), cy = r1(y + size / 2);
  switch (STYLE) {
    case "constellation": {
      const R = r1(size * 0.62);
      return `<path d="M${cx} ${r1(cy - R)}Q${cx} ${cy} ${r1(cx + R)} ${cy}Q${cx} ${cy} ${cx} ${r1(cy + R)}Q${cx} ${cy} ${r1(cx - R)} ${cy}Q${cx} ${cy} ${cx} ${r1(cy - R)}Z" fill="${color}"/>`;
    }
    case "blueprint": {
      const r = r1(size * 0.42), L = r1(size * 0.72);
      return `<g fill="none" stroke="${color}" stroke-width="1.5"><circle cx="${cx}" cy="${cy}" r="${r}"/><path d="M${r1(cx - L)} ${cy}H${r1(cx + L)}M${cx} ${r1(cy - L)}V${r1(cy + L)}"/></g>`;
    }
    case "terminal":
      return `<path d="M${r1(x + size * 0.15)} ${r1(y + size * 0.08)}L${r1(x + size * 0.8)} ${cy}L${r1(x + size * 0.15)} ${r1(y + size * 0.92)}" fill="none" stroke="${t.full}" stroke-width="2.2" stroke-linecap="square"/>`;
    case "halftone": return `<circle cx="${cx}" cy="${cy}" r="${r1(size * 0.48)}" fill="${t.spot ?? color}"/>`;
    case "editorial": return `<rect x="${r1(x)}" y="${r1(cy - 1)}" width="${size}" height="2" fill="${t.text}"/>`;
    case "voxel": return unit(card, x, y, size, size, color, { wt: 1 });
    default: return `<rect x="${r1(x)}" y="${r1(y)}" width="${size}" height="${size}" rx="${rx}" fill="${color}"/>`;
  }
}

/** A highlighted day in the streak graph. */
function highlight(card, x, y, s, cls) {
  const t = card.theme;
  if (STYLE === "constellation") return unit(card, x - 1.5, y - 1.5, s + 3, s + 3, t.full, { wt: 1, halo: true, cls });
  if (STYLE === "halftone" || STYLE === "voxel") return unit(card, x - 1.5, y - 1.5, s + 3, s + 3, t.spot, { wt: 1, cls });
  const rx = { squares: 4, blueprint: 1.5 }[STYLE] ?? 0;
  return `<rect x="${x - 1.5}" y="${y - 1.5}" width="${s + 3}" height="${s + 3}" rx="${rx}" fill="${t.full}" stroke="${t.text}" stroke-width="1.5" class="${cls}"/>`;
}

/** A line that draws itself in (any path, any length). */
function trace(card, d, delay, { color = card.theme.full, width = 1.4, opacity = 0.5, dur = 1.8 } = {}) {
  card.kf("trace", "stroke-dashoffset:100", "stroke-dashoffset:0", { inDur: dur, ease: "cubic-bezier(.4,0,.2,1)" });
  return `<path d="${d}" fill="none" stroke="${color}" stroke-opacity="${opacity}" stroke-width="${width}" stroke-linecap="round" pathLength="100" stroke-dasharray="100" class="trace ${card.d(delay)}"/>`;
}

/** Static CSS a style adds to every card (outside the motion block). */
function styleCss(t) {
  if (STYLE === "terminal" && t.mode === "dark") return `text{filter:drop-shadow(0 0 2.5px ${t.full}59)}`;
  return "";
}

/** What sits behind every card's content. */
function backdrop(card) {
  const t = card.theme, { w, h } = card;
  const fillAll = (f, extra = "") => `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="13" fill="${f}"${extra}/>`;
  switch (STYLE) {
    case "constellation": {
      const rnd = seeded(w * 7 + h * 13 + (t.mode === "dark" ? 1 : 2));
      let stars = "";
      const n = Math.round((w * h) / 5200);
      for (let i = 0; i < n; i++) {
        const x = r1(10 + rnd() * (w - 20)), y = r1(10 + rnd() * (h - 20));
        const r = rnd() < 0.85 ? r1(0.5 + rnd() * 0.5) : r1(1 + rnd() * 0.6);
        const op = (0.2 + rnd() * 0.45).toFixed(2);
        const tw = rnd() < 0.3 ? ` class="tw tw${i % 3}"` : "";
        stars += `<circle cx="${x}" cy="${y}" r="${r}" fill="${t.muted}" opacity="${op}"${tw}/>`;
      }
      card.css(`@keyframes tw{0%,100%{opacity:.12}50%{opacity:.85}}.tw{animation:tw 4.2s ease-in-out infinite}.tw1{animation-duration:5.6s;animation-delay:1.3s}.tw2{animation-duration:3.4s;animation-delay:.6s}`);
      return (
        `<defs><radialGradient id="neb" cx=".8" cy=".25" r=".7"><stop offset="0" stop-color="${t.squares[2]}" stop-opacity="${t.mode === "dark" ? 0.16 : 0.08}"/><stop offset="1" stop-color="${t.squares[2]}" stop-opacity="0"/></radialGradient></defs>` +
        fillAll("url(#neb)") + stars
      );
    }
    case "blueprint": {
      const [minor, major] = t.grid;
      return (
        `<defs><pattern id="gm" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M16 0H0V16" fill="none" stroke="${minor}" stroke-width=".7"/></pattern>` +
        `<pattern id="gM" width="80" height="80" patternUnits="userSpaceOnUse"><path d="M80 0H0V80" fill="none" stroke="${major}" stroke-width="1"/></pattern></defs>` +
        fillAll("url(#gm)") + fillAll("url(#gM)") +
        `<rect x="8" y="8" width="${w - 16}" height="${h - 16}" rx="8" fill="none" stroke="${t.line}" stroke-opacity=".35"/>`
      );
    }
    case "terminal": {
      const px = 1.2, f = t.full;
      const pat = (id, cells) => `<pattern id="${id}" width="${2 * px}" height="${2 * px}" patternUnits="userSpaceOnUse">${cells.map(([a, b]) => `<rect x="${a * px}" y="${b * px}" width="${px}" height="${px}" fill="${f}"/>`).join("")}</pattern>`;
      return `<defs>${pat("dith1", [[0, 0]])}${pat("dith2", [[0, 0], [1, 1]])}${pat("dith3", [[0, 0], [1, 0], [0, 1]])}</defs>`;
    }
    case "halftone":
      return (
        `<defs><pattern id="screen" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><circle cx="3.5" cy="3.5" r=".9" fill="${t.border}"/></pattern></defs>` +
        fillAll("url(#screen)", ` opacity="${t.mode === "dark" ? 0.6 : 0.8}"`)
      );
    default:
      return "";
  }
}

/** What sits over every card's content: scanlines and a vignette on the terminal. */
function overlay(card) {
  const t = card.theme, { w, h } = card;
  if (STYLE !== "terminal") return "";
  const dark = t.mode === "dark";
  return (
    `<defs><pattern id="scan" width="4" height="3" patternUnits="userSpaceOnUse"><rect width="4" height="1" fill="${dark ? "#000000" : t.border}" opacity="${dark ? 0.32 : 0.3}"/></pattern>` +
    (dark ? `<radialGradient id="vig" cx=".5" cy=".5" r=".75"><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></radialGradient>` : "") +
    `</defs><rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="13" fill="url(#scan)"/>` +
    (dark ? `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="13" fill="url(#vig)"/>` : "")
  );
}

/* ---------- 5x7 pixel font for the header name ---------- */

const PIXEL_FONT = {
  A: "01110 10001 10001 11111 10001 10001 10001", B: "11110 10001 10001 11110 10001 10001 11110",
  C: "01110 10001 10000 10000 10000 10001 01110", D: "11110 10001 10001 10001 10001 10001 11110",
  E: "11111 10000 10000 11110 10000 10000 11111", F: "11111 10000 10000 11110 10000 10000 10000",
  G: "01110 10001 10000 10111 10001 10001 01111", H: "10001 10001 10001 11111 10001 10001 10001",
  I: "01110 00100 00100 00100 00100 00100 01110", J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001", L: "10000 10000 10000 10000 10000 10000 11111",
  M: "10001 11011 10101 10101 10001 10001 10001", N: "10001 10001 11001 10101 10011 10001 10001",
  O: "01110 10001 10001 10001 10001 10001 01110", P: "11110 10001 10001 11110 10000 10000 10000",
  Q: "01110 10001 10001 10001 10101 10010 01101", R: "11110 10001 10001 11110 10100 10010 10001",
  S: "01111 10000 10000 01110 00001 00001 11110", T: "11111 00100 00100 00100 00100 00100 00100",
  U: "10001 10001 10001 10001 10001 10001 01110", V: "10001 10001 10001 10001 10001 01010 00100",
  W: "10001 10001 10001 10101 10101 10101 01010", X: "10001 10001 01010 00100 01010 10001 10001",
  Y: "10001 10001 01010 00100 00100 00100 00100", Z: "11111 00001 00010 00100 01000 10000 11111",
  0: "01110 10001 10011 10101 11001 10001 01110", 1: "00100 01100 00100 00100 00100 00100 01110",
  2: "01110 10001 00001 00010 00100 01000 11111", 3: "11110 00001 00001 01110 00001 00001 11110",
  4: "00010 00110 01010 10010 11111 00010 00010", 5: "11111 10000 11110 00001 00001 10001 01110",
  6: "00110 01000 10000 11110 10001 10001 01110", 7: "11111 00001 00010 00100 01000 01000 01000",
  8: "01110 10001 10001 01110 10001 10001 01110", 9: "01110 10001 10001 01111 00001 00010 01100",
  " ": "00000 00000 00000 00000 00000 00000 00000", "-": "00000 00000 00000 01110 00000 00000 00000",
  ".": "00000 00000 00000 00000 00000 00000 00100",
};

/* ---------- the card builder ---------- */

class Card {
  constructor({ w, h, T, theme }) {
    Object.assign(this, { w, h, T, theme });
    this.chars = new Set();
    this.parts = [];
    this.keyframes = new Map();
    this.delays = new Map();
    this.extraCss = [];
  }
  add(svg) {
    this.parts.push(svg);
    return this;
  }
  text(x, y, str, { size = 16, fill = this.theme.text, weight = 400, anchor = "start", cls = "", extra = "" } = {}) {
    for (const ch of String(str)) this.chars.add(ch);
    const c = cls ? ` class="${cls}"` : "";
    const a = anchor !== "start" ? ` text-anchor="${anchor}"` : "";
    const wgt = weight !== 400 ? ` font-weight="${weight}"` : "";
    return `<text x="${r1(x)}" y="${r1(y)}" font-size="${size}" fill="${fill}"${a}${wgt}${c}${extra}>${esc(str)}</text>`;
  }
  /** A delay class for animation-delay, shared by everything that starts at the same moment. */
  d(seconds) {
    const key = Math.max(0, Math.round(seconds * 50));
    this.delays.set(key, key / 50);
    return `d${key}`;
  }
  /**
   * A looping keyframe: hidden (from) -> shown (to) over `inDur`, hold, then back to hidden at `outAt`.
   * Everything shares the card's cycle length, so delays turn into a ripple both in and out.
   */
  kf(name, from, to, { inDur = 0.45, outAt = this.T - 1.5, outDur = 0.35, ease = "cubic-bezier(.2,.8,.2,1)" } = {}) {
    if (this.keyframes.has(name)) return name;
    const p = (s) => r1((s / this.T) * 1000) / 10 + "%";
    this.keyframes.set(
      name,
      `@keyframes ${name}{0%{${from}}${p(inDur)}{${to}}${p(outAt)}{${to}}${p(outAt + outDur)},100%{${from}}}` +
        `.${name}{animation:${name} ${this.T}s ${ease} infinite both}`,
    );
    return name;
  }
  css(rule) {
    this.extraCss.push(rule);
    return this;
  }
  sample(x = this.w - 24) {
    if (!SAMPLE) return "";
    const label = "Sample data";
    const tw = label.length * 12 * CHAR + 20;
    return (
      `<rect x="${r1(x - tw)}" y="20" width="${r1(tw)}" height="24" rx="6" fill="none" stroke="${this.theme.border}"/>` +
      this.text(x - tw / 2, 36.5, label, { size: 12, fill: this.theme.muted, anchor: "middle" })
    );
  }
  async svg(title) {
    const t = this.theme;
    const back = backdrop(this);
    const font = await subsetFont(fontFile, [...this.chars].join("") + " ", { targetFormat: "woff2" });
    const delays = [...this.delays.entries()].map(([k, s]) => `.d${k}{animation-delay:${s}s}`).join("");
    const css =
      `@font-face{font-family:"JBM";src:url(data:font/woff2;base64,${font.toString("base64")}) format("woff2");font-weight:100 800}` +
      `text{font-family:"JBM",ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-ligatures:none;font-feature-settings:"liga" 0,"calt" 0}` +
      `.a{transform-box:fill-box;transform-origin:center}` +
      styleCss(t) +
      // Motion only for people who haven't asked to reduce it. Without it, every card rests on its finished state.
      `@media (prefers-reduced-motion:no-preference){${[...this.keyframes.values()].join("")}${this.extraCss.join("")}${delays}}`;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" role="img" aria-label="${esc(title)}">` +
      `<title>${esc(title)}</title><style>${css}</style>` +
      `<rect x="0.5" y="0.5" width="${this.w - 1}" height="${this.h - 1}" rx="14" fill="${t.card}" stroke="${t.border}"/>` +
      back +
      this.parts.join("") +
      overlay(this) +
      `</svg>`
    );
  }
}

/** A square that pops in. */
const POP = {
  squares: ["opacity:0;transform:scale(.3)", "opacity:1;transform:scale(1)"],
  constellation: ["opacity:0;transform:scale(0)", "opacity:1;transform:scale(1)"],
  // Blueprint cells are plotted: the outline draws itself, then the fill comes in.
  blueprint: ["opacity:0;stroke-dashoffset:100;fill-opacity:0", "opacity:1;stroke-dashoffset:0;fill-opacity:1"],
  // The terminal flickers cells on in hard steps, like a slow redraw.
  terminal: ["opacity:0", "opacity:1", { inDur: 0.25, ease: "steps(2,end)" }],
  // Ink spreads: dots grow from nothing.
  halftone: ["opacity:0;transform:scale(0)", "opacity:1;transform:scale(1)"],
  // Editorial stays quiet: a slow fade, no movement.
  editorial: ["opacity:0", "opacity:1", { inDur: 0.9, ease: "ease-out" }],
  // Voxels drop into place with a small bounce.
  voxel: ["opacity:0;transform:translateY(-16px)", "opacity:1;transform:translateY(0)", { inDur: 0.55, ease: "cubic-bezier(.3,1.45,.5,1)" }],
}[STYLE];

/** The title row every card shares: a prompt-style heading. */
function heading(card, label, x = 32, y = 44) {
  const t = card.theme;
  let out = marker(card, x, y - 13, 12, t.full, 2.5) + card.text(x + 22, y, label, { size: 17, fill: t.muted });
  if (STYLE === "terminal") {
    // A blinking block cursor after the prompt.
    card.css(`@keyframes blink{0%,50%{opacity:1}50.01%,100%{opacity:0}}.blink{animation:blink 1.1s steps(1,end) infinite}`);
    out += `<rect class="blink" x="${r1(x + 22 + (label.length + 0.4) * 17 * CHAR)}" y="${y - 13}" width="${r1(17 * CHAR)}" height="16" fill="${t.full}"/>`;
  }
  return out;
}

/* ---------- data ---------- */

function sampleDays() {
  const rnd = seeded(7);
  const out = {};
  const end = new Date();
  for (let i = 400; i >= 0; i--) {
    const d = new Date(end.getTime() - i * 864e5).toISOString().slice(0, 10);
    out[d] = rnd() < 0.55 ? 0 : Math.ceil(rnd() * 6);
  }
  return out;
}

const days = data?.days ?? sampleDays();
const stats = data?.stats ?? { commits: 120, pullRequests: 14, issues: 6, stars: 9, repos: 12 };
const languages =
  data?.languages ?? { JavaScript: { size: 40 }, Python: { size: 30 }, TypeScript: { size: 20 }, HTML: { size: 6 }, CSS: { size: 4 } };

/** GitHub's own last-year graph: 53 weeks of days, with a 0-4 level each. */
function lastYearWeeks() {
  const LEVEL = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
  if (data?.calendar) {
    return data.calendar.weeks.map((w) => w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: LEVEL[d.contributionLevel] ?? 0 })));
  }
  const dates = Object.keys(days).sort().slice(-371);
  const max = Math.max(1, ...dates.map((d) => days[d]));
  const weeks = [];
  const first = new Date(dates[0] + "T00:00:00Z").getUTCDay();
  let week = [];
  for (let i = 0; i < first; i++) week.push(null);
  for (const d of dates) {
    const c = days[d];
    week.push({ date: d, count: c, level: c === 0 ? 0 : Math.min(4, Math.ceil((c / max) * 4)) });
    if (week.length === 7) weeks.push(week), (week = []);
  }
  if (week.length) weeks.push(week);
  return weeks.slice(-53);
}

function streaks() {
  const dates = Object.keys(days).sort();
  let longest = { length: 0, start: null, end: null };
  let run = { length: 0, start: null };
  for (const d of dates) {
    if (days[d] > 0) {
      run = run.length ? { length: run.length + 1, start: run.start } : { length: 1, start: d };
      if (run.length > longest.length) longest = { length: run.length, start: run.start, end: d };
    } else run = { length: 0, start: null };
  }
  // Current streak: counted back from today, or from yesterday if today has nothing yet.
  let i = dates.length - 1;
  if (i >= 0 && days[dates[i]] === 0) i--;
  let current = { length: 0, start: null, end: null };
  if (i >= 0 && days[dates[i]] > 0) {
    current.end = dates[i];
    while (i >= 0 && days[dates[i]] > 0) (current.length++, (current.start = dates[i]), i--);
  }
  const total = dates.reduce((s, d) => s + days[d], 0);
  // Count from the day the account was made, not the start of that calendar year.
  const since = data?.createdAt ? data.createdAt.slice(0, 10) : dates[0];
  return { longest, current, total, since };
}

/* ---------- 1. header ---------- */

async function photoLevels() {
  // --photo=FILE swaps in another square image for a trial render, using all of it.
  const { file, crop } = args.photo ? { file: path.resolve(args.photo), crop: null } : config.photo;
  // Dots across the square: 40 suits a photo; finer artwork can use more (photo.grid or --grid=).
  const N = Number(args.grid || config.photo.grid || 40);
  let img = sharp(args.photo ? file : fileURLToPath(new URL(file, root)));
  const { hasAlpha } = await img.metadata();
  if (crop) img = img.extract({ left: crop.left, top: crop.top, width: crop.size, height: crop.size });
  const { data: px } = await img
    .resize(N, N, { fit: "fill", kernel: "lanczos3" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const at = (x, y) => [px[(y * N + x) * 4], px[(y * N + x) * 4 + 1], px[(y * N + x) * 4 + 2]];
  const isBg = new Uint8Array(N * N);
  // An image with transparency marks its own background: see-through pixels become empty squares.
  if (hasAlpha) for (let i = 0; i < N * N; i++) isBg[i] = px[i * 4 + 3] < 128 ? 1 : 0;
  // Otherwise the background is grown inward from the photo's edges, starting at the top corners'
  // colour and stepping only between similar neighbours, so a wall that shades from light to dark
  // (or carries a shadow) is still found, while the face, hair and clothes stop the growth.
  else {
    const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const corners = [at(0, 0), at(N - 1, 0), at(0, 1), at(N - 1, 1)];
    const bg = [0, 1, 2].map((k) => corners.reduce((s, c) => s + c[k], 0) / corners.length);
    const queue = [];
    for (let i = 0; i < N; i++)
      for (const [x, y] of [[i, 0], [i, N - 1], [0, i], [N - 1, i]])
        if (!isBg[y * N + x] && d3(at(x, y), bg) < 40) (isBg[y * N + x] = 1), queue.push([x, y]);
    while (queue.length) {
      const [x, y] = queue.pop();
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= N || ny >= N || isBg[ny * N + nx]) continue;
        const c = at(nx, ny);
        const step = d3(c, at(x, y));
        // A wall's shadow is still a neutral grey; skin is warm, and hair, beard and clothes are darker.
        const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        const neutral = Math.max(...c) - Math.min(...c) < 14 && lum >= 95 && lum <= 232;
        if ((step < 16 && d3(c, bg) < 75) || (neutral && step < 30)) (isBg[ny * N + nx] = 1), queue.push([nx, ny]);
      }
    }
  }
  const cells = [];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const c = at(x, y);
      const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      cells.push({ x, y, bg: !!isBg[y * N + x], lum });
    }
  // Spread the subject across all seven shades by rank, darkest first.
  const face = cells.filter((c) => !c.bg).sort((a, b) => a.lum - b.lum);
  // Pixels of the same brightness share a shade, so a flat area in a drawing stays one shade.
  face.forEach((c, i) => (c.dark = i && c.lum === face[i - 1].lum ? face[i - 1].dark : 7 - Math.floor((i / face.length) * 7))); // 7 = darkest, 1 = lightest
  return { N, cells };
}

async function header(theme, photo) {
  const T = 12;
  const card = new Card({ w: FULL, h: 420, T, theme });
  const t = theme;
  card.kf("pop", ...POP);

  // Image (photo.file in config.json): a grid of dots. Light mode prints dark pixels as dark dots;
  // dark mode flips it, so lit surfaces glow on the dark card and the shading still reads.
  const size = 352, x0 = 44, y0 = 34, cell = size / photo.N, sq = cell * 0.82;
  let px = "";
  for (const c of photo.cells) {
    const level = c.bg ? 0 : t.mode === "light" ? c.dark : 8 - c.dark;
    const fill = level === 0 ? t.empty : t.ramp[level - 1];
    px += unit(card, x0 + c.x * cell, y0 + c.y * cell, sq, sq, fill, { rx: 1.6, grow: 1.05, cls: `a pop ${card.d((c.x + c.y) * 0.028)}` });
  }
  card.add(`<g>${px}</g>`);

  // Name: a contribution graph whose squares spell the name in a 5x7 pixel font.
  const name = config.name.toUpperCase().slice(0, 8);
  const cols = name.length * 6 - 1 + 4, rows = 11;
  const gx = 452, gy = 40, gcell = Math.min((FULL - 44 - gx) / cols, 20), gsq = gcell * 0.8;
  const lit = new Set();
  [...name].forEach((ch, i) => {
    const rowsOf = (PIXEL_FONT[ch] ?? PIXEL_FONT[" "]).split(" ");
    rowsOf.forEach((row, ry) => [...row].forEach((bit, rx) => bit === "1" && lit.add(`${2 + i * 6 + rx},${2 + ry}`)));
  });
  const rnd = seeded(name.length * 97 + 11);
  card.kf("lit", "opacity:0", "opacity:1", { inDur: 0.3 });
  let grid = "", on = "", mask = "";
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const r = rnd();
      // Light shades only behind the name, so it stands out; the quieter styles keep it almost empty.
      const quiet = { blueprint: 0.9, editorial: 0.93, voxel: 0.93, terminal: 0.85 }[STYLE];
      const level = quiet ? (r < quiet ? 0 : 1) : r < 0.58 ? 0 : r < 0.88 ? 1 : 2;
      const X = r1(gx + x * gcell), Y = r1(gy + y * gcell), S = r1(gsq);
      // In the night sky the background stars drift off the grid, so only the name sits on it.
      const jit = STYLE === "constellation" && !lit.has(`${x},${y}`);
      const jx = jit ? (rnd() - 0.5) * gcell * 0.8 : 0, jy = jit ? (rnd() - 0.5) * gcell * 0.8 : 0;
      grid += unit(card, X + jx, Y + jy, S, S, t.squares[level], { rx: 3, cls: `a pop ${card.d(x * 0.022 + y * 0.012)}` });
      if (lit.has(`${x},${y}`)) {
        on += unit(card, X, Y, S, S, t.full, { rx: 3, wt: 1, halo: true, cls: `${STYLE === "squares" ? "" : "a "}lit ${card.d(1.5 + x * 0.045)}` });
        mask += `<rect x="${X}" y="${Y}" width="${S}" height="${S}" rx="3" fill="#fff"/>`;
      }
    }
  const gw = cols * gcell;
  if (STYLE === "constellation") {
    // The name as a constellation: lines join neighbouring stars, drawn left to right after they appear.
    const has = (x, y) => lit.has(`${x},${y}`);
    const at = (x, y) => [r1(gx + x * gcell + gsq / 2), r1(gy + y * gcell + gsq / 2)];
    const edges = [];
    for (const key of lit) {
      const [x, y] = key.split(",").map(Number);
      if (has(x + 1, y)) edges.push([x, y, x + 1, y]);
      if (has(x, y + 1)) edges.push([x, y, x, y + 1]);
      if (has(x + 1, y + 1) && !has(x + 1, y) && !has(x, y + 1)) edges.push([x, y, x + 1, y + 1]);
      if (has(x - 1, y + 1) && !has(x - 1, y) && !has(x, y + 1)) edges.push([x, y, x - 1, y + 1]);
    }
    edges.sort((a, b) => Math.min(a[0], a[2]) - Math.min(b[0], b[2]) || a[1] - b[1]);
    const d = edges.map(([a, b, c, e]) => `M${at(a, b).join(" ")}L${at(c, e).join(" ")}`).join("");
    card.add(grid + trace(card, d, 1.7, { opacity: 0.55, width: 1.5, dur: 1.9 }) + on);
  } else if (STYLE === "blueprint") {
    // Drafting guides: a cap line and a baseline drawn across the name, and a figure label.
    // Letters sit on rows 2-8: the cap line is just above row 2, the baseline just below row 8.
    const capY = r1(gy + 2 * gcell - 4), baseY = r1(gy + 8 * gcell + gsq + 4);
    const x1 = r1(gx - 8), x2 = r1(gx + gw - (gcell - gsq) + 8);
    const guides = `M${x1} ${capY}H${x2}M${x1} ${baseY}H${x2}M${r1(x1 + 4)} ${r1(capY - 6)}V${r1(baseY + 6)}M${r1(x2 - 4)} ${r1(capY - 6)}V${r1(baseY + 6)}`;
    card.kf("fade", "opacity:0", "opacity:1", { inDur: 0.5 });
    card.add(
      grid + on + trace(card, guides, 1.4, { color: t.line, opacity: 0.6, width: 1, dur: 1.6 }) +
        card.text(x2, r1(gy + rows * gcell + 12), "fig. 1  name, 5x7 grid", { size: 11, fill: t.muted, anchor: "end", cls: `fade ${card.d(3)}` }),
    );
  } else if (STYLE === "terminal") {
    // A scan beam rolls down over the name once it's drawn. At rest it's invisible.
    const gh = r1(rows * gcell), pc = (sec) => r1((sec / T) * 100) + "%";
    card.css(
      `@keyframes scan{0%,${pc(3.2)}{transform:translateY(0);opacity:0}${pc(3.3)}{opacity:.55}${pc(4.6)}{transform:translateY(${gh}px);opacity:.55}${pc(4.7)},100%{transform:translateY(${gh}px);opacity:0}}` +
        `.scan{animation:scan ${T}s linear infinite}`,
    );
    card.add(grid + on + `<rect class="scan" x="${r1(gx - 6)}" y="${gy - 2}" width="${r1(gw + 6)}" height="3" fill="${t.full}" opacity="0"/>`);
  } else if (STYLE === "halftone") {
    // A second ink, slightly off register, slides into place behind the name.
    card.kf("reg", "opacity:0;transform:translate(9px,5px)", "opacity:.85;transform:translate(2.5px,1.5px)", { inDur: 0.9 });
    const spot = [...lit].map((key) => {
      const [x, y] = key.split(",").map(Number);
      return unit(card, gx + x * gcell, gy + y * gcell, gsq, gsq, t.spot, { wt: 1 });
    }).join("");
    card.add(grid + `<g class="reg ${card.d(1.4)}" opacity=".85" transform="translate(2.5 1.5)">${spot}</g>` + on);
  } else if (STYLE === "editorial") {
    // One thin rule draws under the name. Nothing else moves.
    const uy = r1(gy + 9 * gcell + gsq / 2);
    card.add(grid + on + trace(card, `M${gx} ${uy}H${r1(gx + gw - (gcell - gsq))}`, 3, { color: t.text, opacity: 0.9, width: 1.5, dur: 1.2 }));
  } else if (STYLE === "voxel") {
    card.add(grid + on);
  } else {
  // A soft light sweeps across the lit squares once they're on. At rest it sits off to the left.
  card.css(
    `@keyframes sweep{0%,${r1((3.4 / T) * 100)}%{transform:translateX(0)}${r1((5 / T) * 100)}%,100%{transform:translateX(${r1(gw + 260)}px)}}` +
      `.sweep{animation:sweep ${T}s cubic-bezier(.4,0,.2,1) infinite}`,
  );
  card.add(
    `<defs><linearGradient id="glare" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity="${t.mode === "light" ? 0.55 : 0.6}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
      `<mask id="name">${mask}</mask></defs>` +
      grid + on +
      `<g mask="url(#name)"><rect class="sweep" x="${r1(gx - 220)}" y="${gy}" width="180" height="${r1(rows * gcell)}" fill="url(#glare)"/></g>`,
  );
  }

  // Role and location under the name.
  const ty = gy + rows * gcell + 52;
  const roleSize = Math.min(20, (FULL - 44 - gx) / (config.role.length * CHAR));
  const roleLines = roleSize < 15 ? wrap(config.role, Math.floor((FULL - 44 - gx) / (17 * CHAR)), 2) : [config.role];
  const rs = roleLines.length > 1 ? 17 : r1(roleSize);
  card.kf("rise", "opacity:0;transform:translateY(10px)", "opacity:1;transform:translateY(0)", { inDur: 0.6 });
  roleLines.forEach((line, i) => card.add(card.text(gx, ty + i * (rs + 8), line, { size: rs, cls: `rise ${card.d(2.6)}` })));
  const ly = ty + roleLines.length * (rs + 8) + 18;
  card.add(
    `<g class="rise ${card.d(2.9)}">` + marker(card, gx, ly - 13, 13, t.squares[3], 3) +
      card.text(gx + 24, ly, config.location, { size: 17, fill: t.muted }) + `</g>`,
  );
  return card.svg(`${config.name}: ${config.role}. ${config.location}.`);
}

/* ---------- 2. about: git log --graph ---------- */

async function about(theme) {
  const T = 12;
  const lines = config.about;
  const rowH = 52, top = 96;
  const card = new Card({ w: FULL, h: top + lines.length * rowH + 14, T, theme });
  const t = theme;
  card.add(heading(card, "git log --graph --oneline"));
  const gxl = 52;
  const y = (i) => top + i * rowH;
  const len = (lines.length - 1) * rowH;
  card.kf("branch", `stroke-dashoffset:${len}`, "stroke-dashoffset:0", { inDur: 0.4 + lines.length * 0.45 });
  card.add(`<line x1="${gxl}" y1="${y(0)}" x2="${gxl}" y2="${y(lines.length - 1)}" stroke="${t.squares[2]}" stroke-width="3" stroke-dasharray="${len}" class="branch ${card.d(0.3)}"/>`);
  card.kf("pop", ...POP);
  card.kf("slide", "opacity:0;transform:translateX(-14px)", "opacity:1;transform:translateX(0)", { inDur: 0.5 });
  lines.forEach((l, i) => {
    const hash = createHash("sha1").update(`${l.message}|${l.date}`).digest("hex").slice(0, 7);
    const delay = 0.3 + i * 0.45;
    card.add(unit(card, gxl - 9, y(i) - 9, 18, 18, i === 0 ? t.full : t.squares[3], { rx: 4, wt: i === 0 ? 1 : 0.75, halo: i === 0, cls: `a pop ${card.d(delay)}` }));
    let x = gxl + 34;
    let row = card.text(x, y(i) + 6, hash, { size: 18, fill: t.squares[3], weight: 600 });
    x += (hash.length + 1) * 18 * CHAR;
    if (i === 0) {
      const headLabel = "(HEAD -> main)";
      row += card.text(x, y(i) + 6, headLabel, { size: 18, fill: t.full, weight: 700 });
      x += (headLabel.length + 1) * 18 * CHAR;
    }
    const room = Math.floor((FULL - 60 - 150 - x) / (18 * CHAR));
    const msg = l.message.length > room ? l.message.slice(0, room - 1) + "…" : l.message;
    row += card.text(x, y(i) + 6, msg, { size: 18 });
    row += card.text(FULL - 44, y(i) + 6, l.date, { size: 16, fill: t.muted, anchor: "end" });
    card.add(`<g class="slide ${card.d(delay + 0.1)}">${row}</g>`);
  });
  return card.svg(`About, as a git log: ${lines.map((l) => `${l.message} (${l.date})`).join("; ")}.`);
}

/* ---------- 3. stack ---------- */

async function stack(theme) {
  const T = 12;
  const items = config.stack.slice(0, 16);
  const per = 8, gap = 14, pad = 32;
  const tileW = (FULL - pad * 2 - gap * (per - 1)) / per;
  const rowsN = Math.ceil(items.length / per);
  const top = 72;
  const card = new Card({ w: FULL, h: top + rowsN * (tileW + gap) + pad - gap, T, theme });
  const t = theme;
  card.add(heading(card, `ls stack/  (${items.length})`));
  card.kf("flip", "opacity:0;transform:scaleX(0)", "opacity:1;transform:scaleX(1)", { inDur: 0.5 });
  items.forEach((it, i) => {
    const col = i % per, row = Math.floor(i / per);
    const x = pad + col * (tileW + gap), y = top + row * (tileW + gap);
    const label = it.name.length * 14 * CHAR > tileW - 12 ? it.name.slice(0, Math.floor((tileW - 12) / (14 * CHAR)) - 1) + "…" : it.name;
    card.add(
      `<g class="a flip ${card.d(0.2 + i * 0.12)}">` +
        tile(card, x, y, tileW, tileW, 10, `fill="${t.mode === "light" ? "#fff" : t.squares[0]}" fill-opacity="${t.mode === "light" ? 0.6 : 0.7}" stroke="${t.border}"`) +
        icon(it.icon, x + tileW / 2 - 22, y + 26, 44, t.text) +
        card.text(x + tileW / 2, y + tileW - 22, label, { size: 14, anchor: "middle", fill: t.muted }) +
        `</g>`,
    );
  });
  return card.svg(`Stack: ${items.map((i) => i.name).join(", ")}.`);
}

/* ---------- 4. stats ---------- */

async function statsCard(theme) {
  const T = 11;
  const card = new Card({ w: HALF, h: 380, T, theme });
  const t = theme;
  card.add(heading(card, "stats") + card.sample());
  const rows = [
    ["commits", stats.commits],
    ["PRs", stats.pullRequests],
    ["issues", stats.issues],
    ["stars", stats.stars],
    ["repos", stats.repos],
  ];
  const base = 316, bh = 20, bgap = 4, colW = (HALF - 64) / rows.length;
  card.kf("drop", "opacity:0;transform:translateY(-70px)", "opacity:1;transform:translateY(0)", { inDur: 0.5, ease: "cubic-bezier(.3,1.4,.5,1)" });
  card.kf("fade", "opacity:0", "opacity:1", { inDur: 0.5 });
  rows.forEach(([label, value], i) => {
    // Log scale, so 2 and 200 can share a chart: one block for zero, up to nine.
    const blocks = Math.max(1, Math.min(9, 1 + Math.round(Math.log10(value + 1) * 3.2)));
    const cx = 32 + colW * i + colW / 2;
    for (let b = 0; b < blocks; b++) {
      const fill = value === 0 ? t.squares[1] : t.ramp[Math.min(6, Math.round((b / 8) * 5) + 1)];
      for (let k = 0; k < 2; k++) {
        card.add(unit(card, cx - bh - 2 + k * (bh + 4), base - (b + 1) * (bh + bgap), bh, bh, fill, { rx: 3, cls: `drop ${card.d(0.25 + i * 0.22 + b * 0.09)}` }));
      }
    }
    const topY = base - blocks * (bh + bgap) - 14;
    card.add(card.text(cx, topY, value.toLocaleString("en-US"), { size: 22, weight: 700, anchor: "middle", cls: `fade ${card.d(0.5 + i * 0.22 + blocks * 0.09)}` }));
    card.add(card.text(cx, base + 30, label, { size: 15, fill: t.muted, anchor: "middle" }));
  });
  card.add(`<line x1="32" y1="${base + 4}" x2="${HALF - 32}" y2="${base + 4}" stroke="${t.border}" stroke-width="2"/>`);
  return card.svg(`GitHub stats${SAMPLE ? " (sample data)" : ""}: ${rows.map(([l, v]) => `${v} ${l}`).join(", ")}.`);
}

/* ---------- 5. languages ---------- */

async function languagesCard(theme) {
  const T = 12;
  const card = new Card({ w: HALF, h: 380, T, theme });
  const t = theme;
  card.add(heading(card, "languages") + card.sample());
  const exclude = new Set(config.languages?.exclude ?? []);
  const list = Object.entries(languages).filter(([n]) => !exclude.has(n)).sort((a, b) => b[1].size - a[1].size);
  const total = list.reduce((s, [, v]) => s + v.size, 0) || 1;
  const top = list.slice(0, 5).map(([n, v]) => ({ name: n, share: v.size / total }));
  const rest = 1 - top.reduce((s, l) => s + l.share, 0);
  if (rest > 0.0005) top.push({ name: "Other", share: rest });
  // Whole squares per language (largest remainder), so the grid is exactly 100.
  const raw = top.map((l) => l.share * 100);
  const cells = raw.map(Math.floor);
  let left = 100 - cells.reduce((a, b) => a + b, 0);
  raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => left-- > 0 && cells[i]++);
  const shades = [6, 5, 4, 3, 2, 1].map((k) => t.ramp[k]);
  const order = [];
  cells.forEach((n, li) => { for (let k = 0; k < n; k++) order.push(li); });
  const gx = 32, gy = 82, c = 26, s = 22;
  card.kf("pop", ...POP);
  order.forEach((li, i) => {
    const x = gx + (i % 10) * c, y = gy + Math.floor(i / 10) * c;
    card.add(unit(card, x, y, s, s, shades[li], { rx: 4, cls: `a pop ${card.d(0.2 + i * 0.03)}` }));
  });
  const lx = gx + 10 * c + 34;
  card.kf("fade", "opacity:0", "opacity:1", { inDur: 0.5 });
  top.forEach((l, i) => {
    const y = gy + 14 + i * 40;
    const pct = cells[i] ? `${cells[i]}%` : "<1%";
    card.add(
      `<g class="fade ${card.d(0.4 + i * 0.25)}">` + unit(card, lx, y - 14, 16, 16, shades[i], { rx: 3 }) +
        card.text(lx + 28, y, l.name.length > 14 ? l.name.slice(0, 13) + "…" : l.name, { size: 16 }) +
        card.text(HALF - 32, y, pct, { size: 16, fill: t.muted, anchor: "end" }) + `</g>`,
    );
  });
  card.add(card.text(lx, gy + 10 * c - 4, "by code size, public repos", { size: 12, fill: t.muted }));
  return card.svg(`Languages${SAMPLE ? " (sample data)" : ""}: ${top.map((l, i) => `${l.name} ${cells[i]}%`).join(", ")}.`);
}

/* ---------- 6. streak ---------- */

async function streakCard(theme) {
  const T = 14;
  const card = new Card({ w: FULL, h: 300, T, theme });
  const t = theme;
  const weeks = lastYearWeeks();
  const s = streaks();
  card.add(heading(card, "contributions, last 12 months") + card.sample(FULL - 300));
  const gx = 40, gy = 96, c = 17, sq = 14;
  card.kf("pop", ...POP);
  // Month labels.
  let lastMonth = -1;
  weeks.forEach((w, wi) => {
    const first = w.find(Boolean);
    if (!first) return;
    const m = new Date(first.date + "T00:00:00Z").getUTCMonth();
    if (m !== lastMonth && wi < weeks.length - 2) {
      card.add(card.text(gx + wi * c, gy - 12, new Date(first.date + "T00:00:00Z").toLocaleString("en-GB", { month: "short", timeZone: "UTC" }), { size: 12, fill: t.muted }));
      lastMonth = m;
    }
  });
  const inStreak = new Set();
  if (s.longest.start) for (let d = new Date(s.longest.start + "T00:00:00Z"); d.toISOString().slice(0, 10) <= s.longest.end; d = new Date(d.getTime() + 864e5)) inStreak.add(d.toISOString().slice(0, 10));
  const streakCells = [];
  weeks.forEach((w, wi) =>
    w.forEach((day, di) => {
      if (!day) return;
      const x = gx + wi * c, y = gy + di * c;
      card.add(unit(card, x, y, sq, sq, t.squares[day.level], { rx: 3, cls: `a pop ${card.d(wi * 0.028 + di * 0.01)}` }));
      if (inStreak.has(day.date)) streakCells.push({ x, y, date: day.date });
    }),
  );
  // The longest streak lights up one day at a time (the part of it that falls in this year's graph).
  streakCells.sort((a, b) => a.date.localeCompare(b.date));
  const step = Math.min(0.14, 2.6 / Math.max(1, streakCells.length));
  card.kf("glow", "opacity:0;transform:scale(.6)", "opacity:1;transform:scale(1)", { inDur: 0.25, outAt: T - 1.8 });
  if (STYLE === "constellation" && streakCells.length > 1) {
    // The streak becomes its own little constellation: its days joined in order.
    const d = streakCells.map((c, k) => `${k ? "L" : "M"}${c.x + sq / 2} ${c.y + sq / 2}`).join("");
    card.add(trace(card, d, 2.1, { opacity: 0.7, width: 1.6, dur: Math.max(0.6, streakCells.length * step) }));
  }
  streakCells.forEach((cell, k) => card.add(highlight(card, cell.x, cell.y, sq, `a glow ${card.d(2.1 + k * step)}`)));
  // Legend under the graph.
  const ly = gy + 7 * c + 26;
  card.add(card.text(gx, ly, "Less", { size: 12, fill: t.muted }));
  t.squares.forEach((col, i) => card.add(unit(card, gx + 42 + i * 17, ly - 11, 13, 13, col, { rx: 3 })));
  card.add(card.text(gx + 42 + 5 * 17 + 6, ly, "More", { size: 12, fill: t.muted }));
  card.add(highlight(card, gx + 201.5, ly - 10.5, 12, "") + card.text(gx + 224, ly, "longest streak", { size: 12, fill: t.muted }));

  // Numbers on the right.
  const rx = gx + 53 * c + 40;
  const range = (st) => (st.length ? (st.start === st.end ? fmtDate(st.start) : `${fmtDate(st.start)} – ${fmtDate(st.end)}`) : "no streak right now");
  const block = (y, value, label, sub, delay) =>
    `<g class="fade ${card.d(delay)}">` +
    card.text(rx, y, value, { size: 28, weight: 700 }) +
    card.text(rx, y + 22, label, { size: 14 }) +
    card.text(rx, y + 41, sub, { size: 12, fill: t.muted }) +
    `</g>`;
  card.kf("fade", "opacity:0", "opacity:1", { inDur: 0.5 });
  card.add(block(92, s.total.toLocaleString("en-US"), "total contributions", `since ${fmtDate(s.since)}`, 1.4));
  card.add(block(166, `${s.current.length} day${s.current.length === 1 ? "" : "s"}`, "current streak", range(s.current), 1.7));
  card.add(block(240, `${s.longest.length} day${s.longest.length === 1 ? "" : "s"}`, "longest streak", range(s.longest), 2.0));
  return card.svg(
    `Contribution graph${SAMPLE ? " (sample data)" : ""}: ${s.total} total contributions since ${fmtDate(s.since)}; current streak ${s.current.length} days; longest streak ${s.longest.length} days (${range(s.longest)}).`,
  );
}

/* ---------- 7. projects ---------- */

async function projectsHeading(theme) {
  const T = 10;
  const card = new Card({ w: FULL, h: 96, T, theme });
  const t = theme;
  card.add(card.text(32, 58, "ls ~/projects", { size: 26, weight: 600 }));
  card.add(card.text(32 + 15 * 26 * CHAR, 58, `${config.projects.length} selected`, { size: 16, fill: t.muted }));
  card.kf("pop", ...POP);
  const n = 26;
  for (let i = 0; i < n; i++) {
    const x = FULL - 40 - (n - i) * 22;
    card.add(unit(card, x, 38, 17, 17, t.squares[1 + (i % 4)], { rx: 3.5, cls: `a pop ${card.d(i * 0.06)}` }));
  }
  return card.svg("Projects");
}

async function projectCard(theme, p, index) {
  const T = 11;
  const card = new Card({ w: HALF, h: 250, T, theme });
  const t = theme;
  card.kf("pop", ...POP);
  card.kf("rise", "opacity:0;transform:translateY(8px)", "opacity:1;transform:translateY(0)", { inDur: 0.5 });
  // A strip of squares builds across the top.
  const n = 25;
  for (let i = 0; i < n; i++) card.add(unit(card, 32 + i * 23, 26, 17, 6, t.squares[1 + ((i + index) % 4)], { rx: 2, cls: `a pop ${card.d(i * 0.04)}` }));
  card.add(card.text(32, 78, p.name, { size: 26, weight: 700, cls: `rise ${card.d(0.7)}` }));
  const lines = wrap(p.description, Math.floor((HALF - 64) / (16 * CHAR)), 3);
  lines.forEach((line, i) => card.add(card.text(32, 112 + i * 24, line, { size: 16, fill: t.muted, cls: `rise ${card.d(0.85 + i * 0.08)}` })));
  const by = 214;
  const langColor = data?.languages?.[p.language]?.color ?? t.squares[3];
  let foot = unit(card, 32, by - 13, 14, 14, langColor, { rx: 3, wt: 0.75 }) + card.text(54, by, p.language, { size: 15 });
  let x = HALF - 32;
  for (const tag of [...p.tags].slice(0, 3).reverse()) {
    const w = tag.length * 13 * CHAR + 20;
    x -= w;
    foot += `<rect x="${r1(x)}" y="${by - 18}" width="${r1(w)}" height="25" rx="6" fill="none" stroke="${t.border}" stroke-width="1.5"/>` + card.text(x + w / 2, by - 1, tag, { size: 13, fill: t.muted, anchor: "middle" });
    x -= 8;
  }
  card.add(`<g class="rise ${card.d(1.2)}">${foot}</g>`);
  return card.svg(`${p.name}: ${p.description} Language: ${p.language}. Tags: ${p.tags.join(", ")}.`);
}

/* ---------- 8. links ---------- */

async function linkCard(theme, l, i) {
  const T = 10;
  const card = new Card({ w: 300, h: 96, T, theme });
  const t = theme;
  card.kf("pop", ...POP);
  card.kf("fade", "opacity:0;transform:translateX(-8px)", "opacity:1;transform:translateX(0)", { inDur: 0.45 });
  card.add(`<g class="a pop ${card.d(0.15 + i * 0.12)}">` + tile(card, 22, 22, 52, 52, 10, `fill="${t.squares[0]}"`) + icon(l.icon, 34, 34, 28, t.text) + `</g>`);
  card.add(card.text(92, 57, l.name, { size: 24, weight: 600, cls: `fade ${card.d(0.35 + i * 0.12)}` }));
  // Three squares as an arrow.
  [[250, 40], [259, 49], [250, 58]].forEach(([x, y], k) => card.add(unit(card, x, y - 2, 7, 7, t.squares[3], { rx: 1.5, wt: 0.9, cls: `a pop ${card.d(0.6 + i * 0.12 + k * 0.08)}` })));
  return card.svg(l.name);
}

/* ---------- 9. footer ---------- */

async function footer(theme) {
  const T = 12;
  const card = new Card({ w: FULL, h: 190, T, theme });
  const t = theme;
  const cmd = "$ git push origin main";
  const cw = 20 * CHAR;
  card.add(card.text(40, 62, cmd, { size: 20, weight: 600 }));
  // Typed out: a cover over the command shrinks to the right in steps, one character at a time.
  card.css(
    `@keyframes type{0%{transform:scaleX(1)}${r1((1.4 / T) * 100)}%,${r1(((T - 1.2) / T) * 100)}%{transform:scaleX(0)}${r1(((T - 0.8) / T) * 100)}%,100%{transform:scaleX(1)}}` +
      `.type{transform-box:fill-box;transform-origin:right;animation:type ${T}s steps(${cmd.length},end) infinite both;animation-delay:.2s}`,
  );
  card.add(`<rect x="38" y="38" width="${r1(cmd.length * cw + 6)}" height="32" fill="${t.card}" class="type" style="transform:scaleX(0)"/>`);
  card.kf("pop", ...POP);
  const n = 48, bw = (FULL - 80 - (n - 1) * 5) / n;
  for (let i = 0; i < n; i++) {
    card.add(unit(card, 40 + i * (bw + 5), 92, bw, bw, t.ramp[Math.min(6, 1 + Math.floor((i / n) * 6))], { rx: 3, cls: `a pop ${card.d(1.7 + i * 0.035)}` }));
  }
  card.kf("fade", "opacity:0", "opacity:1", { inDur: 0.5 });
  card.add(card.text(40, 92 + bw + 44, "Everything up-to-date", { size: 20, fill: t.muted, cls: `fade ${card.d(3.6)}` }));
  return card.svg("git push origin main. Everything up-to-date.");
}

/* ---------- write everything ---------- */

// --out=DIR (relative to the repo) renders a trial copy: DIR/cards/*.svg and DIR/README.md.
const outDir = args.out ? args.out.replace(/\/+$/, "") : null;
const out = outDir ? new URL(`${outDir}/cards/`, root) : new URL("cards/", here);
const cardsPath = outDir ? `${outDir}/cards` : "profile/cards";
await mkdir(out, { recursive: true });
for (const f of await readdir(out)) if (f.endsWith(".svg")) await rm(new URL(f, out));

const photo = await photoLevels();
const files = [];
async function write(name, make) {
  for (const mode of ["light", "dark"]) {
    const svg = await make(themes[mode]);
    await writeFile(new URL(`${name}-${mode}.svg`, out), svg);
    files.push(`${name}-${mode}.svg`);
  }
}
await write("header", (t) => header(t, photo));
await write("about", about);
await write("stack", stack);
await write("stats", statsCard);
await write("languages", languagesCard);
await write("streak", streakCard);
await write("projects", projectsHeading);
for (const [i, p] of config.projects.slice(0, 4).entries()) await write(`project-${i + 1}`, (t) => projectCard(t, p, i));
for (const [i, l] of config.links.slice(0, 4).entries()) await write(`link-${i + 1}`, (t) => linkCard(t, l, i));
await write("footer", footer);

/* ---------- README ---------- */

const pic = (name, alt, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="${cardsPath}/${name}-dark.svg"><img src="${cardsPath}/${name}-light.svg" alt="${esc(alt)}" width="${width}"></picture>`;
const linked = (href, inner) => `<a href="${esc(href)}">${inner}</a>`;

const readme = [
  `<!-- Generated by profile/render.mjs from profile/config.json. Edit those, not this file. -->`,
  ``,
  `<p align="center">`,
  pic("header", `${config.name}: ${config.role}. ${config.location}.`, "100%"),
  `</p>`,
  ``,
  `<p align="center">`,
  pic("about", `About me as a git log: ${config.about.map((a) => `${a.message} (${a.date})`).join("; ")}`, "100%"),
  `</p>`,
  ``,
  `<p align="center">`,
  pic("stack", `Stack: ${config.stack.map((s) => s.name).join(", ")}`, "100%"),
  `</p>`,
  ``,
  `<p align="center">`,
  pic("stats", `GitHub stats: ${stats.commits} commits, ${stats.pullRequests} pull requests, ${stats.issues} issues, ${stats.stars} stars, ${stats.repos} repos`, "49%"),
  pic("languages", "Languages across my public repos, by code size", "49%"),
  `</p>`,
  ``,
  `<p align="center">`,
  pic("streak", "My contribution graph for the last 12 months, with my longest streak highlighted", "100%"),
  `</p>`,
  ``,
  `<p align="center">`,
  pic("projects", "Projects", "100%"),
  `</p>`,
  ``,
  `<p align="center">`,
  ...config.projects.slice(0, 4).map((p, i) => linked(p.link, pic(`project-${i + 1}`, `${p.name}: ${p.description}`, "49%"))),
  `</p>`,
  ``,
  `<p align="center">`,
  ...config.links.slice(0, 4).map((l, i) => linked(l.url, pic(`link-${i + 1}`, l.name, "23%"))),
  `</p>`,
  ``,
  `<p align="center">`,
  pic("footer", "git push origin main. Everything up-to-date.", "100%"),
  `</p>`,
  ``,
].join("\n");
await writeFile(new URL(outDir ? `${outDir}/README.md` : "README.md", root), readme);

console.log(`render: wrote ${files.length} ${STYLE} cards to ${cardsPath}/ and ${outDir ? outDir + "/" : ""}README.md${SAMPLE ? " (sample data)" : ""}.`);
