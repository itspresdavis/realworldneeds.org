import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(path, "utf8");
const routes = ["our-story", "get-involved", "contact", "impact", "donate"];

test("editorial routes have static, crawlable clean-URL navigation and the original brand image", async () => {
  const sitemap = await read("dist/sitemap.xml");
  for (const slug of routes) {
    const html = await read(`dist/${slug}.html`);
    assert.ok(sitemap.includes(`<loc>https://www.realworldneeds.org/${slug}</loc>`));
    assert.ok(html.includes(`rel="canonical" href="https://www.realworldneeds.org/${slug}"`));
    assert.match(html, /src="\/brand\/rwn-logo-192\.png"/);
    assert.match(html, /class="editorial-skip" href="#main"/);
    assert.match(html, /<main id="main" tabindex="-1">/);
    for (const label of ["Primary navigation", "Mobile navigation"]) {
      const nav = html.split(`aria-label="${label}">`)[1]?.split("</nav>")[0];
      assert.equal((nav?.match(/aria-current="page"/g) || []).length, 1, label);
    }
    assert.match(html, /<details class="editorial-mobile-menu">\s*<summary>Menu<\/summary>/);
    assert.doesNotMatch(html, /care-drawing\.svg|editorial-graphic/);
    for (const path of ["/", "/directory", ...routes.map((route) => `/${route}`)]) {
      assert.ok(html.includes(`href="${path}"`));
    }
  }
});

test("homepage supplies a direct text directory route without geolocation, WebGL or JavaScript", async () => {
  const html = await read("dist/index.html");
  const fallback = html.match(/<main class="preboot-finder"[\s\S]*?<\/main>/)?.[0] || "";
  assert.match(fallback, /href="\/directory"><strong>Find Help<\/strong>/);
  for (const slug of routes) assert.ok(fallback.includes(`href="/${slug}"`));
  assert.match(html, /<noscript>/);
});

test("story and contact are independently useful and do not publish private records", async () => {
  const story = await read("dist/our-story.html");
  const contact = await read("dist/contact.html");
  assert.match(story, /<h1>Why RWN\?<\/h1>/);
  assert.match(story, /<title>Why RWN\? \| Real World Needs<\/title>/);
  assert.match(story, /href="\/our-story" aria-current="page">Why RWN\?/);
  assert.doesNotMatch(story, /Preston Davis|Pastor Donn|Michael Basiliere|Calvary Chapel|Raynham/i);
  assert.doesNotMatch(story, /docs\.google\.com|tax-deductible|754/);
  assert.match(contact, /mailto:team@realworldneeds\.org/);
  assert.match(contact, /contact the service provider directly/);
  assert.doesNotMatch(contact, /<form/);
});

test("donations page announces coming soon without receiving payments", async () => {
  const html = await read("dist/donate.html");
  assert.match(html, /type="button" disabled>Donate now <span>· Coming soon<\/span>/);
  assert.doesNotMatch(html, /<form|stripe\.com|paypal\.com|givebutter\.com/);
});

test("impact page includes the published total and all category counts without JavaScript", async () => {
  const html = await read("dist/impact.html");
  const english = html.replace(/<span data-rwn-label><span lang="en">([^<]+)<\/span><span lang="es">[^<]+<\/span><\/span>/g, "$1");
  assert.match(english, /<h1>RWN IMPACT<\/h1>/);
  assert.match(english, /<h2 id="impact-heading">ITEMS DISTRIBUTED BY RWN<\/h2>/);
  assert.match(html, /<span lang="es">IMPACTO DE RWN<\/span>/);
  assert.match(html, /<span lang="es">ARTÍCULOS DISTRIBUIDOS POR RWN<\/span>/);
  assert.doesNotMatch(html, /handed (out|to)|directly to (a person|recipients)|confirmar que se entregaron/i);
  assert.match(html, /type="module" src="\/impact\.js"/);
  const data = JSON.parse(await read("dist/impact-summary.json"));
  const total = Object.values(data.totals).reduce((sum, count) => sum + count, 0);
  assert.ok(english.includes(`data-impact-total>${total.toLocaleString("en-US")}</p>`));
  assert.ok(english.includes(`datetime="${data.updatedAt}"`));
  assert.doesNotMatch(html, /Not yet published|\{\{impact/i);
  const rows = [...english.matchAll(/<dd data-count="(\w+)">([\d,]+)<\/dd>/g)];
  assert.equal(rows.length, 7);
  assert.deepEqual(Object.fromEntries(rows.map(([, key, count]) => [key, Number(count.replaceAll(",", ""))])), data.totals);
  assert.match(html, /<details class="editorial-impact-details" open>/);
  assert.match(english, /Shoes<small>Pairs<\/small><\/dt><dd data-count="shoes">/);
  assert.match(english, /Clean socks<small>Pairs<\/small><\/dt><dd data-count="socks">/);
  assert.match(english, /Hygiene<small>Individual items or sealed packs<\/small>/);
  assert.match(html, /Individual bottles/);
  assert.match(html, /Individual food units, not meals/);
  assert.doesNotMatch(html, /\$0\b/);
  const directory = await read("dist/directory/index.html");
  assert.match(directory, /Start with a need or a place/);
  assert.match(directory, /href="\/directory\/help\/food"/);
});
