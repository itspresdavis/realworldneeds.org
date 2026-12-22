import { distanceKm, isExactServiceSite } from "../src/utils/geo.js";
import { sourceClosureNotice } from "../src/utils/source-status.js";
import { resourceScope, sameScopedMunicipality } from "../src/utils/resource-scope.js";

const types = (resource) => new Set([resource.category, ...(resource.secondaryCategories || [])]);
const physicalSite = (resource) => resource.kind === "direct" && isExactServiceSite(resource);
const compareText = (left, right) => left < right ? -1 : left > right ? 1 : 0;

// Prepare each listing once per immutable build snapshot. A separate lookup
// for each catalog prevents stale locations leaking across source refreshes.
export function createRelatedLookup(catalog) {
  const byCountry = new Map();
  for (const candidate of catalog) {
    const country = String(candidate.country || "").trim();
    if (!country || sourceClosureNotice(candidate)) continue;
    if (country === "Global" && !["locator", "network"].includes(candidate.kind)) continue;
    if (!byCountry.has(country)) byCountry.set(country, []);
    byCountry.get(country).push({
      candidate,
      categories: [...types(candidate)],
      physical: physicalSite(candidate),
      scope: resourceScope(candidate),
    });
  }
  return (resource) => rankRelated(resource, byCountry.get(String(resource.country || "").trim()) || []);
}

export function relatedResources(resource, catalog) {
  return createRelatedLookup(catalog)(resource);
}

// A country is a selection boundary, not a promise of local coverage or eligibility.
// Coverage markers and contact channels must never influence proximity ranking.
function rankRelated(resource, listings) {
  const sourceTypes = types(resource);
  const sourceScope = resourceScope(resource);
  const physicalSource = physicalSite(resource);
  const candidates = [];
  for (const { candidate, categories, physical, scope } of listings) {
    if (candidate.id === resource.id) continue;
    let typeOverlap = 0;
    for (const type of categories) if (sourceTypes.has(type)) typeOverlap++;
    if (!typeOverlap) continue;
    const distance = physicalSource && physical
      ? distanceKm(resource.lat, resource.lng, candidate.lat, candidate.lng)
      : Number.POSITIVE_INFINITY;
    const municipal = sameScopedMunicipality(sourceScope, scope);
    const nearby = sourceScope.type === "municipal" && distance <= 25;
    const regional = scope.type === "regional" && sourceScope.administrativeArea
      && scope.administrativeArea === sourceScope.administrativeArea;
    // National/global finders are useful fallbacks. Distant physical sites or
    // other cities' directories are not fallbacks merely because the country matches.
    const broad = ["national", "global"].includes(scope.type) && candidate.kind !== "direct";
    const band = municipal ? 0 : nearby ? 1 : regional ? 2 : broad ? 3 : 4;
    if (band === 4) continue;
    let score = typeOverlap * 45 + (candidate.kind === "direct" ? 8 : 0);
    if (distance <= 25) score += 70 - distance;
    else if (distance <= 100) score += 30 - distance * .18;
    else if (distance <= 250) score += 8;
    candidates.push({ candidate, distance, score, typeOverlap, band, scope });
  }
  candidates.sort((a, b) => a.band - b.band || b.score - a.score || a.distance - b.distance
      || compareText(a.candidate.name, b.candidate.name) || compareText(a.candidate.id, b.candidate.id));

  const seen = new Set();
  return candidates.filter(({ candidate }) => {
    if (seen.has(candidate.id)) return false;
    seen.add(candidate.id);
    return true;
  }).slice(0, 6);
}
