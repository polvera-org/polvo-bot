// node --test scripts/app-icons.test.mjs
// The app's icons (app-icons.mjs): the committed SVGs are what the engine draws now, they hold
// only the tokens' colours written out, the maskable tile keeps Polvo in its safe zone, and the
// badge is white with the face cut out.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  MASKABLE_SHARE,
  ROOT,
  badgeIcon,
  charPalette,
  frameBox,
  iconFrame,
  pngFiles,
  svgFiles,
} from "./app-icons.mjs";

const palette = charPalette();

test("the committed SVG icons are what the engine draws now", () => {
  for (const [rel, svg] of Object.entries(svgFiles()))
    assert.equal(readFileSync(path.join(ROOT, rel), "utf8"), svg, `${rel}: run node scripts/app-icons.mjs`);
  execFileSync(process.execPath, [path.join(ROOT, "scripts/app-icons.mjs"), "--check"]);
});

test("the colours are the light theme's tokens, written out; nothing an icon file cannot read", () => {
  assert.match(palette["sil-lagoon"], /^#[0-9a-f]{6}$/);
  assert.match(palette.ink, /^#[0-9a-f]{6}$/);
  for (const [rel, svg] of Object.entries(svgFiles())) {
    assert.doesNotMatch(svg, /var\(|color-mix\(|d=""/, rel);
    const colours = new Set(svg.match(/#[0-9a-f]{6}\b/gi).map((c) => c.toLowerCase()));
    for (const c of colours) assert.ok(Object.values(palette).includes(c), `${rel}: ${c}`);
    // Polvo is the lagoon octopus with ink eyes
    assert.ok(colours.has(palette["sil-lagoon"]) && colours.has(palette.ink), rel);
  }
});

test("the plain icon is cropped to the drawing; the maskable one keeps it in the 80% safe zone", () => {
  const frame = iconFrame();
  const box = frameBox(frame);
  const files = svgFiles();
  const plain = files["apps/web/public/icon.svg"];
  assert.equal(plain, files["apps/www/public/favicon.svg"]);
  const r = (n) => String(Math.round(n * 100) / 100);
  assert.ok(plain.includes(`viewBox="${r(box.x)} ${r(box.y)} ${r(box.side)} ${r(box.side)}"`));
  assert.ok(box.side > 60 && box.side < 100, `the drawing is ${box.side} units across`);

  const tile = files["apps/web/public/icon-maskable.svg"];
  assert.match(tile, new RegExp(`<rect width="100" height="100" fill="${palette.ink}"/>`));
  // the drawing's square, centred, with its corners inside the safe circle (radius 40)
  assert.ok((MASKABLE_SHARE * 100 * Math.SQRT2) / 2 <= 40);
  const [, tx, ty, k] = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(tile).map(Number);
  const left = tx + box.x * k;
  const top = ty + box.y * k;
  assert.ok(Math.abs(left - (100 - MASKABLE_SHARE * 100) / 2) < 0.05, `left ${left}`);
  assert.ok(Math.abs(top - (100 - MASKABLE_SHARE * 100) / 2) < 0.05, `top ${top}`);
});

test("the icon is the seed polvo's drawing: the octopus, at rest", () => {
  const frame = iconFrame();
  assert.equal(frame.spec.shape, "octopus");
  assert.equal(frame.spec.color, "lagoon");
  assert.equal(frame.eyes.length, 2);
  assert.match(svgFiles()["apps/web/public/icon.svg"], /data-part="shape"/);
});

test("the badge is a white silhouette with the face cut out", () => {
  const badge = badgeIcon(iconFrame());
  assert.match(badge, /<mask id="face"/);
  assert.match(badge, /<g mask="url\(#face\)"/);
  assert.doesNotMatch(badge, /#[0-9a-f]{6}/i);
  assert.equal(pngFiles().length, 6);
});
