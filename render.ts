// A tiny dependency-free rasterizer and PNG writer.
//
// The entry image is drawn into a supersampled framebuffer with filled
// shapes and stroke-font text (see font.ts), downsampled once, and encoded
// as a PNG with node:zlib. Nothing here reads the clock, randomness, the
// network or the filesystem, so two runs produce byte-identical output.

import { deflateSync } from "node:zlib";
import { GLYPHS } from "./font.ts";

export type Rgb = [number, number, number];

const SS = 2; // supersampling factor
export const SIZE = 1024; // final image is SIZE x SIZE

class Canvas {
  w: number;
  h: number;
  data: Uint8Array;

  constructor() {
    this.w = SIZE * SS;
    this.h = SIZE * SS;
    this.data = new Uint8Array(this.w * this.h * 3);
  }

  set(x: number, y: number, c: Rgb): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.data[i] = c[0];
    this.data[i + 1] = c[1];
    this.data[i + 2] = c[2];
  }

  fillRect(x: number, y: number, w: number, h: number, c: Rgb): void {
    const x0 = Math.round(x * SS);
    const y0 = Math.round(y * SS);
    const x1 = Math.round((x + w) * SS);
    const y1 = Math.round((y + h) * SS);
    for (let yy = y0; yy < y1; yy++)
      for (let xx = x0; xx < x1; xx++) this.set(xx, yy, c);
  }

  fillDisc(cx: number, cy: number, r: number, c: Rgb): void {
    const x0 = Math.floor((cx - r) * SS);
    const x1 = Math.ceil((cx + r) * SS);
    const y0 = Math.floor((cy - r) * SS);
    const y1 = Math.ceil((cy + r) * SS);
    const rr = r * SS;
    const ccx = cx * SS;
    const ccy = cy * SS;
    for (let yy = y0; yy <= y1; yy++)
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - ccx;
        const dy = yy - ccy;
        if (dx * dx + dy * dy <= rr * rr) this.set(xx, yy, c);
      }
  }

  fillEllipseRot(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    deg: number,
    c: Rgb,
  ): void {
    const a = (deg * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const R = Math.max(rx, ry) + 2;
    const x0 = Math.floor((cx - R) * SS);
    const x1 = Math.ceil((cx + R) * SS);
    const y0 = Math.floor((cy - R) * SS);
    const y1 = Math.ceil((cy + R) * SS);
    for (let yy = y0; yy <= y1; yy++)
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx / SS - cx;
        const dy = yy / SS - cy;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        if ((lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1)
          this.set(xx, yy, c);
      }
  }

  thickLine(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    w: number,
    c: Rgb,
  ): void {
    const r = w / 2;
    const minx = Math.floor((Math.min(x1, x2) - r - 1) * SS);
    const maxx = Math.ceil((Math.max(x1, x2) + r + 1) * SS);
    const miny = Math.floor((Math.min(y1, y2) - r - 1) * SS);
    const maxy = Math.ceil((Math.max(y1, y2) + r + 1) * SS);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    for (let yy = miny; yy <= maxy; yy++)
      for (let xx = minx; xx <= maxx; xx++) {
        const px = xx / SS;
        const py = yy / SS;
        let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        const qx = x1 + t * dx - px;
        const qy = y1 + t * dy - py;
        if (qx * qx + qy * qy <= r * r) this.set(xx, yy, c);
      }
  }

  polyline(pts: [number, number][], w: number, c: Rgb): void {
    for (let i = 0; i + 1 < pts.length; i++)
      this.thickLine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, c);
  }

  ring(cx: number, cy: number, r: number, w: number, c: Rgb): void {
    const pts: [number, number][] = [];
    const n = 44;
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    this.polyline(pts, w, c);
  }

  roundRect(x: number, y: number, w: number, h: number, r: number, c: Rgb): void {
    this.fillRect(x + r, y, w - 2 * r, h, c);
    this.fillRect(x, y + r, w, h - 2 * r, c);
    this.fillDisc(x + r, y + r, r, c);
    this.fillDisc(x + w - r, y + r, r, c);
    this.fillDisc(x + r, y + h - r, r, c);
    this.fillDisc(x + w - r, y + h - r, r, c);
  }

  rectOutline(
    x: number,
    y: number,
    w: number,
    h: number,
    lw: number,
    c: Rgb,
  ): void {
    this.thickLine(x, y, x + w, y, lw, c);
    this.thickLine(x + w, y, x + w, y + h, lw, c);
    this.thickLine(x + w, y + h, x, y + h, lw, c);
    this.thickLine(x, y + h, x, y, lw, c);
  }

  // Stroke-font text, horizontally centred at cx, glyph tops at y.
  // `size` is the cap height in final pixels. Returns the drawn width.
  text(
    str: string,
    cx: number,
    y: number,
    size: number,
    c: Rgb,
    spacing = 0,
    weight = 1,
  ): number {
    const scale = size / 14;
    const charW = 10 * scale;
    const width = str.length * charW + Math.max(0, str.length - 1) * spacing;
    let x = cx - width / 2;
    const sw = Math.max(1.1, size * 0.105 * weight);
    for (const ch of str) {
      if (ch === ".") {
        this.fillDisc(x + charW / 2, y + size * 0.95, size * 0.075, c);
      } else if (ch === ":") {
        this.fillDisc(x + charW / 2, y + size * 0.3, size * 0.075, c);
        this.fillDisc(x + charW / 2, y + size * 0.8, size * 0.075, c);
      } else {
        const glyph = GLYPHS[ch];
        if (glyph) {
          for (const stroke of glyph) {
            const pts: [number, number][] = stroke.map(([gx, gy]) => [
              x + gx * scale,
              y + gy * scale,
            ]);
            if (pts.length === 1) this.fillDisc(pts[0][0], pts[0][1], sw / 2, c);
            else this.polyline(pts, sw, c);
          }
        }
      }
      x += charW + spacing;
    }
    return width;
  }

  downsample(): Uint8Array {
    const out = new Uint8Array(SIZE * SIZE * 3);
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let dy = 0; dy < SS; dy++)
          for (let dx = 0; dx < SS; dx++) {
            const i = ((y * SS + dy) * this.w + (x * SS + dx)) * 3;
            r += this.data[i];
            g += this.data[i + 1];
            b += this.data[i + 2];
          }
        const n = SS * SS;
        const o = (y * SIZE + x) * 3;
        out[o] = Math.round(r / n);
        out[o + 1] = Math.round(g / n);
        out[o + 2] = Math.round(b / n);
      }
    return out;
  }
}

// --- PNG encoding -------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++)
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcData = new Uint8Array(4 + data.length);
  crcData.set(out.subarray(4, 8), 0);
  crcData.set(data, 4);
  dv.setUint32(8 + data.length, crc32(crcData));
  return out;
}

export function encodePng(rgb: Uint8Array): Uint8Array {
  const raw = new Uint8Array(SIZE * (SIZE * 3 + 1));
  for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE * 3 + 1)] = 0;
    raw.set(rgb.subarray(y * SIZE * 3, (y + 1) * SIZE * 3), y * (SIZE * 3 + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, SIZE);
  dv.setUint32(4, SIZE);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array(idat)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// --- Music helpers ------------------------------------------------------

const LETTER_STEP: Record<string, number> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
};

export interface ParsedNote {
  label: string; // e.g. "F#4" or "Bb3"
  step: number; // diatonic steps above C0
  accidental: "" | "#" | "b";
}

export function parseNote(raw: string): ParsedNote {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(raw.trim());
  if (!m) throw new Error(`unparsable note: ${raw}`);
  const octave = parseInt(m[3], 10);
  return {
    label: raw.trim(),
    step: octave * 7 + LETTER_STEP[m[1]],
    accidental: (m[2] as "" | "#" | "b") ?? "",
  };
}

// --- The scene ----------------------------------------------------------

export interface SceneConfig {
  inkTop: Rgb;
  inkBottom: Rgb;
  glow: Rgb;
  gold: Rgb;
  goldLight: Rgb;
  goldDim: Rgb;
  cream: Rgb;
  panel: Rgb;
  panelInk: Rgb;
  staffInk: Rgb;
  titleSize: number;
  panelY: number;
  panelH: number;
  staffTop: number;
  staffGap: number;
}

function drawSharp(cv: Canvas, cx: number, cy: number, h: number, c: Rgb): void {
  const w = h * 0.52;
  const lw = h * 0.075;
  cv.thickLine(cx - w * 0.22, cy - h / 2, cx - w * 0.3, cy + h / 2, lw, c);
  cv.thickLine(cx + w * 0.26, cy - h / 2, cx + w * 0.18, cy + h / 2, lw, c);
  cv.thickLine(cx - w / 2, cy - h * 0.14, cx + w / 2, cy - h * 0.24, h * 0.13, c);
  cv.thickLine(cx - w / 2, cy + h * 0.24, cx + w / 2, cy + h * 0.14, h * 0.13, c);
}

function drawFlat(cv: Canvas, cx: number, cy: number, h: number, c: Rgb): void {
  const s = h / 14;
  const pts: [number, number][] = [
    [2.4, 0],
    [2.4, 14],
  ].map(([gx, gy]) => [cx - 5 * s + gx * s, cy - h / 2 + gy * s] as [number, number]);
  cv.polyline(pts, h * 0.085, c);
  const bulb: [number, number][] = [
    [2.4, 8.2],
    [5.4, 7.7],
    [7.4, 9.3],
    [7.2, 12.3],
    [5.1, 13.9],
    [2.4, 13.1],
  ].map(([gx, gy]) => [cx - 5 * s + gx * s, cy - h / 2 + gy * s] as [number, number]);
  cv.polyline(bulb, h * 0.085, c);
}

export function renderEntryPng(
  notes: ParsedNote[],
  melodyNo: string,
  placeholder: boolean,
  cfg: SceneConfig,
): Uint8Array {
  const cv = new Canvas();

  // Background: vertical gradient with a soft warm glow behind the panel.
  for (let y = 0; y < cv.h; y++) {
    const t = y / cv.h;
    const r = cfg.inkTop[0] + (cfg.inkBottom[0] - cfg.inkTop[0]) * t;
    const g = cfg.inkTop[1] + (cfg.inkBottom[1] - cfg.inkTop[1]) * t;
    const b = cfg.inkTop[2] + (cfg.inkBottom[2] - cfg.inkTop[2]) * t;
    for (let x = 0; x < cv.w; x++) {
      const dx = x / SS - 512;
      const dy = y / SS - 470;
      const d2 = (dx * dx + dy * dy) / (640 * 640);
      const glow = Math.max(0, 1 - d2) * 0.16;
      const i = (y * cv.w + x) * 3;
      cv.data[i] = Math.min(255, Math.round(r + cfg.glow[0] * glow));
      cv.data[i + 1] = Math.min(255, Math.round(g + cfg.glow[1] * glow));
      cv.data[i + 2] = Math.min(255, Math.round(b + cfg.glow[2] * glow));
    }
  }

  // Double gold frame.
  cv.rectOutline(26, 26, SIZE - 52, SIZE - 52, 3, cfg.gold);
  cv.rectOutline(40, 40, SIZE - 80, SIZE - 80, 1.2, cfg.goldDim);

  // Header.
  cv.text("SYMPHONY", 512, 62, 30, cfg.goldLight, 16, 1);
  cv.thickLine(140, 78, 330, 78, 1.6, cfg.goldDim);
  cv.thickLine(694, 78, 884, 78, 1.6, cfg.goldDim);
  cv.text("YOUR MELODY", 512, 108, cfg.titleSize, cfg.cream, 4, 1.35);
  cv.text("PRELUDE - RHAPSODY NO. 1", 512, 224, 25, cfg.goldDim, 6, 1);

  // Panel with a soft shadow.
  const px = 64;
  const pw = SIZE - 128;
  cv.roundRect(px + 4, cfg.panelY + 12, pw, cfg.panelH, 26, [4, 6, 12]);
  cv.roundRect(px, cfg.panelY, pw, cfg.panelH, 26, cfg.panel);

  // Staff.
  const staffX0 = 118;
  const staffX1 = 906;
  const bottomLineStep = 30; // E4, the bottom line of the treble staff
  const staffBottom = cfg.staffTop + 4 * cfg.staffGap;
  for (let i = 0; i < 5; i++) {
    const y = cfg.staffTop + i * cfg.staffGap;
    cv.thickLine(staffX0, y, staffX1, y, 2.6, cfg.staffInk);
  }
  // Closing double barline.
  cv.thickLine(staffX1 - 12, cfg.staffTop, staffX1 - 12, staffBottom, 2.4, cfg.staffInk);
  cv.thickLine(staffX1 - 4, cfg.staffTop, staffX1 - 4, staffBottom, 5, cfg.staffInk);

  // A stylised treble clef: stem, spiral around the G line, crown loop.
  const clefX = 148;
  const gLineY = cfg.staffTop + 3 * cfg.staffGap;
  cv.thickLine(clefX, cfg.staffTop - 26, clefX, staffBottom + 52, 5, cfg.panelInk);
  const spiral: [number, number][] = [];
  const spiralSteps = 64;
  for (let i = 0; i <= spiralSteps; i++) {
    const t = i / spiralSteps;
    const a = -Math.PI / 2 + t * Math.PI * 2 * 1.6;
    const r = 17.5 - 11 * t;
    spiral.push([clefX + Math.cos(a) * r, gLineY + 4 + Math.sin(a) * r]);
  }
  cv.polyline(spiral, 4.8, cfg.panelInk);
  const crown: [number, number][] = [];
  const crownSteps = 36;
  for (let i = 0; i <= crownSteps; i++) {
    const a = (i / crownSteps) * Math.PI * 2;
    crown.push([
      clefX + Math.cos(a) * 7.5,
      cfg.staffTop - 13 + Math.sin(a) * 11,
    ]);
  }
  cv.polyline(crown, 4.4, cfg.panelInk);
  cv.polyline(
    [
      [clefX, staffBottom + 52],
      [clefX - 10, staffBottom + 66],
      [clefX - 2, staffBottom + 76],
      [clefX + 8, staffBottom + 68],
    ],
    4.6,
    cfg.panelInk,
  );

  // Notes.
  const nx0 = 216;
  const nx1 = 872;
  const stepY = (step: number) =>
    staffBottom - (step - bottomLineStep) * (cfg.staffGap / 2);
  notes.forEach((note, i) => {
    const x = nx0 + (notes.length === 1 ? 0 : (i * (nx1 - nx0)) / (notes.length - 1));
    const y = stepY(note.step);

    // Ledger lines for notes outside the staff.
    for (let s = bottomLineStep - 2; s >= note.step; s -= 2)
      if (s <= note.step + 1)
        cv.thickLine(x - 27, stepY(s), x + 27, stepY(s), 2.6, cfg.staffInk);
    for (let s = bottomLineStep + 10; s <= note.step + 1; s += 2)
      if (s >= bottomLineStep + 10)
        cv.thickLine(x - 27, stepY(s), x + 27, stepY(s), 2.6, cfg.staffInk);

    // Accidental.
    if (note.accidental === "#") drawSharp(cv, x - 38, y, 46, cfg.panelInk);
    if (note.accidental === "b") drawFlat(cv, x - 36, y, 46, cfg.panelInk);

    // Stem (up below the middle line, down on or above it), then the head.
    if (note.step >= 34) cv.thickLine(x - 16, y, x - 16, y + 94, 3.4, cfg.panelInk);
    else cv.thickLine(x + 16, y, x + 16, y - 94, 3.4, cfg.panelInk);
    cv.fillEllipseRot(x, y, 17.5, 12, -18, cfg.panelInk);

    // Number badge above the staff.
    const badgeY = cfg.panelY + 52;
    cv.fillDisc(x, badgeY, 14, cfg.gold);
    cv.text(String(i + 1), x, badgeY - 8.5, 17, cfg.panelInk, 0, 1.2);

    // Note-name label under the staff.
    cv.text(note.label, x, staffBottom + 74, 33, cfg.panelInk, 0, 1.1);
  });

  // Melody number.
  cv.text("MELODY NO.", 512, cfg.panelY + cfg.panelH + 38, 27, cfg.gold, 10, 1);
  cv.text(melodyNo, 512, cfg.panelY + cfg.panelH + 78, 96, cfg.goldLight, 2, 1.3);
  cv.fillEllipseRot(168, cfg.panelY + cfg.panelH + 122, 9, 9, 45, cfg.gold);
  cv.fillEllipseRot(856, cfg.panelY + cfg.panelH + 122, 9, 9, 45, cfg.gold);

  // Footer.
  cv.text("PRELUDE PASS - BNB CHAIN", 512, 902, 21, cfg.goldDim, 6, 1);

  // Placeholder safety band: impossible to miss, removed with the flag.
  if (placeholder) {
    cv.fillRect(0, SIZE - 46, SIZE, 46, [168, 30, 30]);
    cv.text(
      "PLACEHOLDER DATA - REPLACE BEFORE SUBMISSION",
      512,
      SIZE - 37,
      21,
      [255, 255, 255],
      1,
      1.1,
    );
  }

  return encodePng(cv.downsample());
}
