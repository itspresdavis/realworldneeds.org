import test from "node:test";
import assert from "node:assert/strict";
import { rankFinderRecords } from "../src/utils/finder-ranking.js";
import { resolveSearchIntent, resourceMatchesIntent } from "../src/utils/search-intent.js";
import { resourceSearchScore } from "../src/utils/search.js";

const rows = Array.from({ length: 2057 }, (_, id) => ({
  id,
  name: ["Cliníc", "Centro", "Aide", "Water", "École"][id % 5] + (id % 11),
  category: id % 4 === 0 ? "food" : "water",
  services: ["Drinking water"],
  country: "France",
  city: id % 2 ? "Paris" : "Rouen",
  kind: "direct"
}));
const current = () => true;

test("sliced ranking retains relevance, locale order and stable ties across broad and narrow searches", async () => {
  for (const [query, place] of [["water", ""], ["water", "Paris"], ["food", "Rouen"], ["no such provider", ""]]) {
    const intent = resolveSearchIntent(query, place);
    const expected = rows.filter(row => resourceMatchesIntent(row, intent) && resourceSearchScore(row, intent.query) >= 0);
    expected.sort((a, b) => resourceSearchScore(b, intent.query) - resourceSearchScore(a, intent.query) || a.name.localeCompare(b.name));
    const ranked = await rankFinderRecords(rows, intent, current);
    assert.deepEqual(ranked.map(row => row.id), expected.map(row => row.id));
  }
  assert.equal(rows[0].id, 0, "ranking leaves the source array untouched");
});

test("a superseded draft stops between slices before the rest of the catalog is scored", async () => {
  let active = true, reads = 0, clock = 0;
  const records = new Proxy(rows, {
    get(target, key) {
      if (/^\d+$/.test(key)) reads++;
      return target[key];
    }
  });
  const result = await rankFinderRecords(records, resolveSearchIntent("water"), () => active,
    () => { active = false; }, () => clock += 3);
  assert.equal(result, null);
  assert.ok(reads > 0 && reads < rows.length);
});
