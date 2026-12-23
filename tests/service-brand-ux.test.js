import { serviceActions } from "../src/utils/service-access.js";
import { isMappableSite } from "../src/utils/map-precision.js";
import { phoneLinks } from "../src/utils/phone.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { resources } from "../src/data/resources.js";

const text = (path) => readFile(path, "utf8");

const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

test("RWN publishes one crawlable brand mark across favicon, manifest, organization schema, and app chrome", async () => {
  const [homepage, manifestText, mark, presentation, logo] = await Promise.all([
    text("dist/index.html"),
    text("dist/site.webmanifest"),
    text("dist/rwn-mark.svg"),
    text("dist/src/professional.js"),
    readFile("dist/brand/rwn-logo-192.png")
  ]);
  const manifest = JSON.parse(manifestText);

  assert.match(homepage, /<link rel="icon" type="image\/svg\+xml" href="\/rwn-mark\.svg"/);
  assert.match(homepage, /"logo":\s*"https:\/\/www\.realworldneeds\.org\/rwn-mark\.svg"/);
  assert.doesNotMatch(homepage, /"logo":\s*"https:\/\/www\.realworldneeds\.org\/media\/earth-blue-marble\.jpg"/);
  assert.ok(manifest.icons?.some((icon) => icon.src === "/rwn-mark.svg" && icon.type === "image/svg+xml"));
  assert.match(mark, /viewBox="0 0 512 512"/);
  assert.match(mark, /Real World Needs/);
  assert.match(presentation, /\/brand\/rwn-logo-192\.png/);
  assert.deepEqual([...logo.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "canonical app logo should be a real PNG, not encoded text");
  assert.ok(logo.length > 5000, "canonical app logo should contain production image data");
});

test("every major public page family carries the same official RWN logo in its visible header", async () => {
  const sampleService = resources.find((resource) => resource.id === "whitechapel-mission") || resources[0];
  const pages = [
    "dist/index.html",
    "dist/directory/index.html",
    `dist/service/${sampleService.id}/index.html`,
    "dist/transparency.html",
    "dist/privacy.html",
    "dist/editorial-policy.html",
    "dist/accessibility.html",
    "dist/sources/index.html",
    "dist/404.html"
  ];

  for (const path of pages) {
    const html = await text(path);
    const headers = [...html.matchAll(/<header class="rwn-site-header">([\s\S]*?)<\/header>/g)];
    assert.equal(headers.length, 1, path);
    const brand = headers[0][1].match(/<a class="rwn-site-brand" href="\/">([\s\S]*?)<\/a>/)?.[1];
    assert.ok(brand, path);
    assert.match(brand, /<img src="\/brand\/rwn-logo-192\.png" alt="" width="44" height="44" \/>/, path);
    assert.match(brand, /<strong>Real World Needs<\/strong>/, path);
    assert.doesNotMatch(html, /<span class="legal-brand__mark">RWN<\/span>/, `${path} must not fall back to a text placeholder logo`);
  }
});

test("service landing pages surface reviewed next steps before the caution/detail block", async () => {
  const samples = [
    resources.find((resource) => resource.kind === "direct" && resource.phone),
    resources.find((resource) => resource.id === "paris-water-450019158"),
    resources.find((resource) => resource.id === "philly-food-31"),
    resources.find((resource) => resource.kind === "locator"),
    resources.find((resource) => resource.kind === "network")
  ];
  assert.ok(samples.every(Boolean), "the samples cover reviewed, held, network and locator entries");
  assert.ok(samples.some(isMappableSite), "include a reviewable map link");

  for (const resource of samples) {
    const html = await text(`dist/service/${resource.id}/index.html`);
    const actionsAt = html.indexOf('class="service-next-steps"');
    const cautionAt = html.indexOf('class="policy-note"');
    assert.ok(actionsAt >= 0, `${resource.id} should have a next-step action bar`);
    assert.ok(cautionAt > actionsAt, `${resource.id} should show next steps before caution/details`);
    assert.ok(html.includes(`href="${escapeHtml(resource.sourceUrl)}"`), `${resource.id} should link its reviewed source in the next steps`);
    const mapLinks = [...html.matchAll(/href="\/#resource=([^"]+)"/g)].map(match => match[1]);
    if (isMappableSite(resource)) {
      assert.ok(mapLinks.length > 0, resource.id);
      assert.ok(mapLinks.every(id => id === encodeURIComponent(resource.id)), resource.id);
    } else {
      assert.deepEqual(mapLinks, [], resource.id);
    }

    for (const { href } of phoneLinks(resource.phone)) {
      assert.ok(html.includes(`href="${href}"`), `${resource.id} should expose its unambiguous phone numbers as call actions`);
    }
    if (resource.serviceAccess) {
      for (const action of serviceActions(resource)) {
        assert.ok(html.includes(`href="${escapeHtml(action.href)}"`));
        assert.ok(html.includes(escapeHtml(action.label)));
      }
      assert.doesNotMatch(html, /(?:destination|query|ll|daddr)=40\.7219/);
    } else if (isMappableSite(resource)) {
      const point = encodeURIComponent(`${resource.lat},${resource.lng}`);
      assert.match(html, /maps\.apple\.com/);
      assert.ok(html.includes(`&amp;ll=${point}"`), resource.id);
      assert.ok(html.includes(`google.com/maps/search/?api=1&amp;query=${point}"`), resource.id);
    } else {
      assert.doesNotMatch(html, /maps\.apple\.com|google\.com\/maps\//, resource.id);
    }
  }
});
