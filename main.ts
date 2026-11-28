// Melody in Frame: Show Your SYMPHONY Prelude Notes.
//
// Renders the entrant's personal eight-note melody — from the Your Melody
// section of SYMPHONY Prelude — as one carefully framed score card and
// writes it to /output/entry.png. The gate wants a whole PNG of at most
// 1 MiB and 1024 x 1024 pixels; this program writes exactly 1024 x 1024,
// deterministically, with no input, no network and no dependencies beyond
// Node itself. The melody data lives in melody.ts.

import { writeFileSync, mkdirSync } from "node:fs";
import { DATA_IS_PLACEHOLDER, MELODY_NO, NOTES } from "./melody.ts";
import { parseNote, renderEntryPng, type SceneConfig } from "./render.ts";

const scene: SceneConfig = {
  inkTop: [10, 13, 26],
  inkBottom: [17, 23, 43],
  glow: [216, 164, 65],
  gold: [201, 152, 58],
  goldLight: [240, 197, 105],
  goldDim: [148, 124, 74],
  cream: [246, 238, 219],
  panel: [248, 242, 226],
  panelInk: [22, 29, 52],
  staffInk: [43, 53, 84],
  titleSize: 88,
  panelY: 282,
  panelH: 402,
  staffTop: 390,
  staffGap: 34,
};

function main(): void {
  const notes = NOTES.map(parseNote);
  if (notes.length !== 8) {
    throw new Error(`a Prelude melody has eight notes, got ${notes.length}`);
  }
  const png = renderEntryPng(notes, MELODY_NO, DATA_IS_PLACEHOLDER, scene);
  mkdirSync("/output", { recursive: true });
  writeFileSync("/output/entry.png", png);
}

main();
