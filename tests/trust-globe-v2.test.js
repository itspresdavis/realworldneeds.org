import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("production globe starts calm, zooms deeply, and preserves ordinary page scrolling", async () => {
  const app = await readFile("dist/src/app.js", "utf8");

  assert.match(app, /return window\.innerWidth <= 600 \? 8\.0 : 12\.0/);
  assert.match(app, /const DEFAULT_RESOURCE = null/);
  assert.match(app, /const initialResource = resources\.some\([^\n]+\) \? requestedResource : null/);
  assert.match(app, /autoRotate: false/);
  assert.match(app, /inspectorOpen: Boolean\(initialResource \|\| initialFinderHistory\?\.selectedId\)/);
  assert.match(app, /PerspectiveCamera\(42, 1, 0\.02, 100\)/);
  assert.match(app, /globeViewProfile\(state\.zoom \* state\.ambientZoom/);
  assert.match(app, /minimumCameraDistance/);
  assert.match(app, /createGlobeSurface\(THREE, createGlobeTexture\(\), globeLandMask\)/);
  assert.match(app, /pointPickThresholdWorld/);
  assert.match(app, /classifyGlobeDragIntent/);

  // Wheel ownership is resolved per gesture by classifyWheelIntent. The
  // invariant that matters is that the listener returns without calling
  // preventDefault unless that decision was "zoom".
  const wheel = app.match(/globeStage\.addEventListener\("wheel", \(event\) => \{([\s\S]*?)\}, \{ passive: false \}\);/)?.[1] || "";
  assert.match(wheel, /classifyWheelIntent\(/);
  assert.match(wheel, /if \(intent !== "zoom"\) return;/);
  assert.match(wheel, /event\.preventDefault\(\)/);
  assert.ok(
    wheel.indexOf('if (intent !== "zoom") return;') < wheel.indexOf("event.preventDefault()"),
    "ordinary wheel scrolling must escape before preventDefault"
  );
  assert.match(wheel, /zoomTowardPointer\(/);
});

test("globe points communicate listing type without category-colored visual noise", async () => {
  const points = await readFile("src/globe-points.js", "utf8");
  assert.match(points, /attribute float pointKind/);
  assert.match(points, /attribute float pointDensity/);
  assert.match(points, /RWN_POINT_COLORS/);
  assert.match(points, /resourcePointKind/);
  assert.match(points, /isDirect/);
  assert.match(points, /isLocator/);
  assert.match(points, /isNetwork/);
  assert.match(points, /locationEntries/);
  assert.match(points, /THREE\.NormalBlending/);
  assert.doesNotMatch(points, /categories\[resource\.category\]\.color/);
});

test("homepage uses one final presentation system and plain organizational language", async () => {
  const html = await readFile("dist/index.html", "utf8");
  const presentation = await readFile("scripts/professional-seo.mjs", "utf8");
  const copy = await readFile("src/professional.js", "utf8");
  const refinement = await readFile("src/refinement.js", "utf8");

  assert.match(html, /\/src\/clarity\.css\?v=/);
  assert.doesNotMatch(html, /\/src\/professional\.css\?v=/);
  assert.doesNotMatch(presentation, /href=\"\/src\/professional\.css/);
  assert.match(copy, /Find help/);
  const helpCopy = /Free food, water, clothing, shelter and healthcare\. Search by need or place to find a service and how to reach it\./;
  assert.match(copy, helpCopy);
  assert.match(html, helpCopy);
  assert.match(copy, /Browse the directory/);
  assert.match(copy, /Contact local emergency services\. This directory is not an emergency service\./);
  assert.doesNotMatch(copy, /care-drawing\.svg/);
  assert.doesNotMatch(refinement, /No account|No paywall|Original sources/);
});

test("generated public pages use the same official mark and compact shared presentation", async () => {
  const directory = await readFile("dist/directory/index.html", "utf8");
  const pages = await readFile("public/finish-directory.css", "utf8");

  assert.match(directory, /\/brand\/rwn-logo-192\.png/);
  assert.match(directory, /\/professional-pages\.[a-f0-9]{12}\.css\?v=/);
  assert.match(directory, /<h1>Find free help<\/h1>/);
  assert.doesNotMatch(directory, /Text directory/);
  assert.match(pages, /--dir-ink:\s*var\(--ui-ink\)/);
  assert.match(pages, /font:\s*730 clamp\(2\.1rem, 4vw, 3\.65rem\)/);
});
