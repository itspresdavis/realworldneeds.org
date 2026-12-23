import assert from "node:assert/strict";
import test from "node:test";
import { resources } from "../src/data/resources.js";
import { isMappableSite } from "../src/utils/map-precision.js";

const byId = new Map(resources.map(row => [row.id, row]));

test("the satellite layer requires a supported physical record with publisher evidence", () => {
  const fountain = byId.get("paris-water-450019158");
  assert.equal(isMappableSite(fountain), true);
  assert.equal(isMappableSite(null), false);
  for (const patch of [
    { kind: "network" }, { kind: "locator" },
    { locationPrecision: undefined }, { locationPrecision: "coverage" },
    { locationPrecision: "address" }, { locationPrecision: "contact-only" },
    { sourceUrl: "https://opendata.paris.fr.example.com/" },
    { datasetId: "unreviewed" }, { sourceRecordId: " " }, { address: "" }, { verificationMethod: "" },
    { lat: NaN }, { lng: Infinity }, { lng: "2.3" }, { lat: 0, lng: 0 },
    { lat: fountain.lng, lng: fountain.lat }, { lat: 48.852, lng: 2.348 }
  ]) {
    assert.equal(isMappableSite({ ...fountain, ...patch }), false, JSON.stringify(patch));
  }
});

test("collection eligibility excludes delivery-only, closed and unconfirmed branches", () => {
  const centre = resources.find(row => row.datasetId === "trussell-food-bank-centres" && isMappableSite(row));
  assert.ok(centre);
  for (const collectionStatus of ["Closed", "Temporarily closed", "Delivery only", undefined]) {
    assert.equal(isMappableSite({ ...centre, collectionStatus }), false);
  }
});

test("held sites stay in the catalog and changing the listing slug cannot bypass a source hold", () => {
  for (const id of [
    "bowery-mission", // Legacy coordinates with no explicit site precision.
    "crisis-skylight-birmingham", // Address geocode.
    "la-regional-food-bank", // Coverage only.
    "mx-dfimb001105", // Coarse point.
    "philly-food-31", // Conflicting addresses at one point.
    "philly-food-335", // Changed provider coordinates.
    "title-x-04f4ced3-05df-48bd-b485-043a72d588b5", // Missing in the current finder.
    "title-x-1e5b1186-12da-43c0-a268-e585e5d4bc22" // Mobile service.
  ]) {
    const resource = byId.get(id);
    assert.ok(resource, id);
    assert.equal(isMappableSite(resource), false, id);
    assert.equal(isMappableSite({ ...resource, id: "renamed" }), false, id);
  }
});

test("only reviewed service points enter the map without changing the catalog or separating co-located listings", () => {
  const approved = resources.filter(isMappableSite);
  assert.equal(approved.length, 9459);
  const points = new Set(approved.map(({ lat, lng }) => [lat, lng].join(",")));
  assert.equal(points.size, 9406);
  for (const resource of approved) {
    assert.equal(resource.kind, "direct");
    assert.equal(resource.locationPrecision, "exact");
    assert.ok(resource.verificationMethod);
    assert.ok(resource.sourceRecordId);
  }
});
