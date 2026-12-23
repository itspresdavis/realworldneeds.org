import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { FRANCE_LAYER, GLOBAL_LAYER, imageryDetail, nationalMapTile, satelliteLink } from "../src/utils/imagery.js";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const json = async path => JSON.parse(await read(path));
const nyc = { x: 77191, y: 98552, z: 18 };

test("US aerial imagery stays registered to street-level XYZ pixels, including adjacent tile edges", () => {
  const bounds = tile => {
    const url = new URL(nationalMapTile(tile));
    assert.equal(url.hostname, "imagery.nationalmap.gov");
    assert.equal(url.searchParams.get("bboxSR"), "3857");
    assert.equal(url.searchParams.get("imageSR"), "3857");
    assert.equal(url.searchParams.get("size"), "256,256");
    return url.searchParams.get("bbox").split(",").map(Number);
  };
  // Independently computed XYZ tile offsets in pixels, measured from the NW corner.
  for (const [tile, lat, lng, px, py] of [
    [nyc, 40.7219, -73.9932, 203.78965, 94.12455],
    [{ x: 10483, y: 25329, z: 16 }, 37.7823, -122.4132, 91.39541, 84.91795]
  ]) {
    const [west, south, east, north] = bounds(tile);
    const radians = Math.PI / 180;
    const x = 6378137 * lng * radians;
    const y = 6378137 * Math.asinh(Math.tan(lat * radians));
    assert.ok(Math.abs(256 * (x - west) / (east - west) - px) < 0.001);
    assert.ok(Math.abs(256 * (north - y) / (north - south) - py) < 0.001);
    assert.equal(bounds({ ...tile, x: tile.x + 1 })[0], east);
    assert.equal(bounds({ ...tile, y: tile.y + 1 })[3], south);
  }
});

test("WMTS imagery uses Web Mercator and matches tile rows to Y and columns to X", () => {
  assert.match(GLOBAL_LAYER, /_3857\/default\/g\/\{z\}\/\{y\}\/\{x\}\.jpg$/);
  const france = new URL(FRANCE_LAYER).searchParams;
  assert.equal(france.get("TILEMATRIXSET"), "PM");
  assert.equal(france.get("TILEMATRIX"), "{z}");
  assert.equal(france.get("TILEROW"), "{y}");
  assert.equal(france.get("TILECOL"), "{x}");
});

test("local detail requires both matching geography and country, including islands", () => {
  for (const [lat, lng, country, expected] of [
    [40.71, -74, "United States", "naip"],
    [37.78, -122.41, "United States of America", "naip"],
    [18.39601, -66.07386, "Puerto Rico", "territories"],
    [17.72692, -64.74848, "U.S. Virgin Islands", "territories"],
    [48.86, 2.35, "France", "ign"],
    [43.65, -79.38, "Canada", null],
    [32.4, -117.06, "Mexico", null],
    [51.51, -0.12, "United Kingdom", null],
    [48.86, 2.35, null, null],
    [48.86, 2.35, "United States", null],
    [40.71, -74, "Puerto Rico", null]
  ]) assert.equal(imageryDetail({ lat, lng }, country), expected, String(country));
});

test("external satellite view centers on the unrounded source point without sending listing or visitor data", () => {
  const site = { lat: -37.8186719039, lng: 144.9721467387, name: "Water", address: "Example St", id: "example" };
  const url = new URL(satelliteLink(site));
  assert.equal(url.origin + url.pathname, "https://www.google.com/maps/@");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    api: "1", map_action: "map", center: "-37.8186719039,144.9721467387", zoom: "19", basemap: "satellite"
  });
  assert.equal(url.hash, "");
});

test("the build ships pinned Leaflet code, styles and license locally and loads the viewer on demand", async () => {
  const version = (await json("package.json")).dependencies.leaflet;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal((await json("package-lock.json")).packages["node_modules/leaflet"].version, version);
  const [build, viewer, app, home] = await Promise.all(
    ["scripts/build.mjs", "src/satellite-view.js", "src/app.js", "index.html"].map(read)
  );
  for (const ext of ["js", "css"]) {
    const asset = "/vendor/leaflet-" + version + "." + ext;
    assert.ok(build.includes("dist" + asset), asset);
    assert.ok(viewer.includes(asset), asset);
  }
  assert.ok(build.includes("node_modules/leaflet/LICENSE"));
  assert.ok(build.includes("dist/vendor/leaflet-LICENSE.txt"));
  assert.match(app, /import\(["']\.\/satellite-view\.js["']\)/);
  assert.doesNotMatch(home, /satellite-view\.js|\/vendor\/leaflet-/);
});

test("the production CSP allows only the four imagery origins for external images and keeps them out of scripts", async () => {
  const { headers } = (await json("vercel.json")).headers.find(rule => rule.source === "/(.*)");
  const policy = headers.find(header => header.key.toLowerCase() === "content-security-policy").value;
  const directives = new Map(policy.split(";").map(part => {
    const [name, ...values] = part.trim().split(/\s+/);
    return [name, new Set(values)];
  }));
  const hosts = ["https://tiles.maps.eox.at", "https://data.geopf.fr",
    "https://imagery.nationalmap.gov", "https://basemap.nationalmap.gov"];
  assert.deepEqual(directives.get("img-src"), new Set(["'self'", "data:", ...hosts]));
  for (const source of [GLOBAL_LAYER, FRANCE_LAYER, nationalMapTile(nyc)]) {
    assert.ok(hosts.includes(new URL(source).origin));
  }
  for (const host of hosts) {
    for (const directive of ["script-src", "style-src", "connect-src"]) {
      assert.ok(!directives.get(directive).has(host), host + " in " + directive);
    }
  }
});
