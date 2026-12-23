import assert from "node:assert/strict";
import test from "node:test";
import { siteHeader } from "../scripts/site-shell.mjs";

// Check both native link sets emitted by the actual shared header. A page
// outside the main menu must not announce Home as its current destination.
function currentDestinations(path) {
  const navs = [...siteHeader(path).matchAll(/<nav\b[^>]*>([\s\S]*?)<\/nav>/g)];
  assert.equal(navs.length, 2);
  return navs.map(([, links]) =>
    [...links.matchAll(/<a\b[^>]*\baria-current="([^"]+)"[^>]*>/g)]
      .map(([anchor, current]) => [anchor.match(/href="([^"]+)"/)?.[1], current])
  );
}

for (const path of ["/", "/directory", "/impact", "/our-story", "/get-involved", "/contact"]) {
  test(`${path} is the only current page in each navigation`, () => {
    for (const current of currentDestinations(path)) assert.deepEqual(current, [[path, "page"]]);
  });
}

for (const path of ["/directory/help/food", "/directory/local/peru/lima", "/service/example"]) {
  test(`${path} marks Directory as the current section without claiming an exact match`, () => {
    for (const current of currentDestinations(path)) assert.deepEqual(current, [["/directory", "location"]]);
  });
}

for (const path of ["/privacy", "/terms", "/accessibility", "/404", "/editorial-policy", "/sources", "/transparency", "/missing-page"]) {
  test(`${path} has no false current destination`, () => {
    for (const current of currentDestinations(path)) assert.deepEqual(current, []);
  });
}
