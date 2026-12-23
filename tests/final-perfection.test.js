import { serviceContactMarkup } from "../scripts/service-contact.mjs";
import { resources } from "../src/data/resources.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [app, index, seo, pagesCss, refinement, professional] = await Promise.all([
  readFile(new URL("../src/app.js", import.meta.url), "utf8"),
  readFile(new URL("../index.html", import.meta.url), "utf8"),
  readFile(new URL("../scripts/service-contact.mjs", import.meta.url), "utf8"),
  readFile(new URL("../public/professional-pages.css", import.meta.url), "utf8"),
  readFile(new URL("../src/refinement.js", import.meta.url), "utf8"),
  readFile(new URL("../src/professional.js", import.meta.url), "utf8")
]);

test("preboot and initialized finder use one canonical task message and need order", () => {
  const message = "Free food, water, clothing, shelter and healthcare. Search by need or place to find a service and how to reach it.";
  assert.match(app, /<h1>Find help<\/h1>/);
  assert.match(app, /placeholder="Search by service or place"/);
  assert.match(index, /<h1>Find help<\/h1>/);
  assert.ok(index.includes(`<p>${message}</p>`));
  assert.match(refinement, /Search by service or place/);
  assert.ok(professional.includes(message));
  assert.match(index, /Food[\s\S]*Water[\s\S]*Shelter[\s\S]*Clothing[\s\S]*Hygiene[\s\S]*Health care/);
});

test("the directory remains available during startup and the map shortcut has a focusable target", () => {
  assert.match(index, /class="finder-directory-entry" href="\/directory"/);
  assert.match(professional, /link\.href = "\/directory"/);
  assert.match(professional, /mapLink\.href = "#service-map"/);
  assert.match(professional, /intro\.append\(link, mapLink\)/);
  assert.match(app, /<section id="service-map" tabindex="-1"/);
});

test("static preboot needs wrap on narrow screens and explain the short initialization handoff", () => {
  assert.match(index, /preboot-finder__status/);
  assert.match(index, /Loading the map/);
  assert.doesNotMatch(index, /\.preboot-finder nav \{ flex-wrap:nowrap; overflow-x:auto/);
});

test("resource-finder actions stay capability-aware instead of promising a route", () => {
  const noMap = /maps\.apple|google\.com\/maps|Directions|\/#resource=/;
  for (const kind of ["locator", "network"]) {
    const markup = serviceContactMarkup({ id: "fixture", kind, name: "Regional help", sourceUrl: "https://example.org/", lat: 42, lng: -71 });
    assert.doesNotMatch(markup, noMap);
    assert.match(markup, /not a walk-in location/);
  }
  const unverified = { id: "fixture", kind: "direct", name: "Service site", sourceUrl: "https://example.org/", lat: 42, lng: -71 };
  const held = resources.find(row => row.id === "philly-food-31");
  assert.equal(held?.locationPrecision, "exact", "a held publisher point can still claim exact precision");
  for (const site of [unverified, held]) {
    const markup = serviceContactMarkup(site);
    assert.doesNotMatch(markup, noMap, site.id);
    assert.ok(markup.includes(`href="${site.sourceUrl}"`), site.id);
  }
  const fountain = resources.find(row => row.id === "paris-water-450019158");
  assert.ok(fountain);
  const direct = serviceContactMarkup(fountain);
  const directions = direct.match(/href="(https:\/\/www\.google\.com\/maps\/dir\/[^"]+)"/)?.[1];
  assert.ok(directions);
  const destination = new URL(directions.replaceAll("&amp;", "&")).searchParams.get("destination");
  assert.equal(destination, `${fountain.lat},${fountain.lng}`);
  assert.match(direct, />Directions</);
  assert.ok(direct.includes(`href="/#resource=${fountain.id}"`));
  assert.match(seo, /not a walk-in location/);
  assert.match(seo, /Contact the provider/);
  assert.match(pagesCss, /\.service-next-steps__context/);
});
