import { querySearchTokens, resourceSearchScore } from "./search.js";
import { resourceMatchesIntent } from "./search-intent.js";

// Yield through a browser task, not a microtask. This gives input and scrolling
// a chance to run even while a broad query is scoring the entire catalog.
const yieldToBrowser = () => globalThis.scheduler?.yield?.() ??
  new Promise(resolve => setTimeout(resolve, 0));

const compareNames = (a, b) => a.name.localeCompare(b.name);
const nameOrders = new WeakMap();

// Locale-aware comparisons of 10,000 names can monopolize a frame by themselves.
// Sort small runs, then merge them in bounded slices. Equal names keep source
// order. Only a broad search needs this index, shared by subsequent keystrokes.
async function indexNames(records, yieldTask, now) {
  const run = 256;
  let rows = [], started = now();
  for (let i = 0; i < records.length; i += run) {
    rows.push(...records.slice(i, i + run).sort(compareNames));
    if (now() - started >= 5) {
      await yieldTask();
      started = now();
    }
  }
  for (let size = run; size < rows.length; size *= 2) {
    const merged = [];
    for (let start = 0; start < rows.length; start += size * 2) {
      const mid = Math.min(start + size, rows.length);
      const end = Math.min(mid + size, rows.length);
      let left = start, right = mid;
      while (left < mid || right < end) {
        const takeLeft = right === end || (left < mid && compareNames(rows[left], rows[right]) <= 0);
        merged.push(takeLeft ? rows[left++] : rows[right++]);
        if (merged.length % 128 === 0 && now() - started >= 5) {
          await yieldTask();
          started = now();
        }
      }
    }
    rows = merged;
  }
  return new Map(rows.map((row, index) => [row, index]));
}

export async function rankFinderRecords(records, intent, current, yieldTask = yieldToBrowser, now = () => performance.now()) {
  const tokens = querySearchTokens(intent.query);
  const matches = [];
  let started = now();
  for (let index = 0; index < records.length; index++) {
    if (index % 32 === 0 && now() - started >= 5) {
      await yieldTask();
      if (!current()) return null;
      started = now();
    }
    const resource = records[index];
    if (!resourceMatchesIntent(resource, intent)) continue;
    const score = resourceSearchScore(resource, tokens);
    if (score >= 0) matches.push({ resource, score });
  }
  if (!current()) return null;
  // Compute each score once, outside the sort comparator. An empty query
  // preserves source order, including for a radius-only search.
  if (intent.query) {
    if (matches.length > 768) {
      if (!nameOrders.has(records)) nameOrders.set(records, indexNames(records, yieldTask, now));
      const order = await nameOrders.get(records);
      if (!current()) return null;
      for (const match of matches) match.position = order.get(match.resource);
      matches.sort((a, b) => b.score - a.score || a.position - b.position);
    } else {
      matches.sort((a, b) => b.score - a.score || compareNames(a.resource, b.resource));
    }
  }
  return matches.map(match => match.resource);
}
