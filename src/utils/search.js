// One local matcher for the finder and text directory. Match word starts, never
// arbitrary interiors. Completed WIC is a known program intent, so only its
// exact token matches; shorter Wi and explicit Wick keep normal prefix behavior.
export const normalizeSearch = (value) =>
  String(value || "")
    .normalize("NFKD")
    // Keep accent-insensitive Latin searches without erasing meaningful marks
    // in other scripts (for example Ukrainian ї or Indic vowel signs).
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, "$1")
    .toLowerCase()
    .replace(/\b(?:[a-z]\.){2,}/g, (value) => value.replaceAll(".", ""))
    .replace(/['’]/g, "")
    .replace(/wi[\s-]?fi\b/g, "wifi")
    .replace(/\bfood[\s-]+bank(s?)\b/g, "foodbank$1")
    .replace(/[^\p{L}\p{N}\p{M}+]+/gu, " ")
    .trim()
    // Split only a complete, bounded UK postcode-shaped token. Partial codes,
    // ZIPs and ordinary word prefixes retain their existing search behavior.
    .replace(/(^| )([a-z]{1,2}\d[a-z\d]?)(\d[abd-hjlnp-uw-z]{2})(?= |$)/g, "$1$2 $3");

const aliases = new Map();
for (const group of [
  "food meal meals pantry pantries groceries grocery hunger comida comidas alimento alimentos nourriture repas foood",
  "water drink drinking refill hydration agua eau watre fountain fountains fontaine fontaines bebedero bebederos",
  "shelter housing homeless homelessness bed refuge albergue refugio alojamiento abrigo abri shleter sheltor",
  "hygiene shower showers laundry toilet toilets bathroom bathrooms restroom restrooms toilettes sanisette sanisettes wc sanitaires toiletries ducha duchas bano banos lavanderia banho douche douches hygene",
  "clothing clothes coat coats shoes blanket blankets ropa roupas vetement vetements clohtes",
  "health doctor doctors clinic clinics dental dentist medical mental healthcare salud saude sante medico medica clinica clinicas clinique cliniques",
  "referral directory directories locator navigation advice casework",
  "diaper diapers panales",
  "charging chargers charger",
]) {
  const [need, ...words] = group.split(" ");
  for (const word of words) aliases.set(word, need);
}
aliases.set("nyc", "new york city");
// These are explicit user-supplied country qualifiers, never an inferred
// visitor location. Keep them separate from service synonym expansion.
const countryQualifier = (term) => /^(uk|gb|gbr|united kingdom)$/.test(term) ? "united kingdom"
  : /^(us|usa|united states(?: of america)?)$/.test(term) ? "united states" : "";
const stateNames = /* @__PURE__ */ (() => new Map(`AL:Alabama|AK:Alaska|AZ:Arizona|AR:Arkansas|CA:California|CO:Colorado|CT:Connecticut|DE:Delaware|DC:District of Columbia|FL:Florida|GA:Georgia|HI:Hawaii|ID:Idaho|IL:Illinois|IN:Indiana|IA:Iowa|KS:Kansas|KY:Kentucky|LA:Louisiana|ME:Maine|MD:Maryland|MA:Massachusetts|MI:Michigan|MN:Minnesota|MS:Mississippi|MO:Missouri|MT:Montana|NE:Nebraska|NV:Nevada|NH:New Hampshire|NJ:New Jersey|NM:New Mexico|NY:New York|NC:North Carolina|ND:North Dakota|OH:Ohio|OK:Oklahoma|OR:Oregon|PA:Pennsylvania|RI:Rhode Island|SC:South Carolina|SD:South Dakota|TN:Tennessee|TX:Texas|UT:Utah|VT:Vermont|VA:Virginia|WA:Washington|WV:West Virginia|WI:Wisconsin|WY:Wyoming`
  .toLowerCase().split("|").map((state) => state.split(":"))))();
// Do not turn ordinary words, unfinished Wi/WIC, or a single ambiguous token
// into a location constraint. Full single-word state names remain available.
const stateCodes = /^(?:a[klrz]|c[aot]|dc|fl|ga|i[al]|k[sy]|m[adinost]|n[cdehjmvy]|oh|pa|ri|s[cd]|t[nx]|ut|v[at]|w[avy])$/;
function searchRegions(value, country) {
  if (normalizeSearch(country) !== "united states") return [];
  const address = normalizeSearch(value);
  const postalState = address.match(/(?:^| )([a-z]{2}) +\d{5}(?: |$)/)?.[1];
  if (postalState && stateNames.has(postalState)) return [postalState];
  // Full states must be components/endings, not a prefix like Massachusetts
  // Avenue. This is derived address evidence, never a new coverage claim.
  const components = String(value || "").split(/[,;]|\band\b/i).map(normalizeSearch);
  return [...stateNames].filter(([, name]) => components.some((part) =>
    part === name || part.endsWith(` ${name}`))).map(([code]) => code);
}
const multiwordAliases = /* @__PURE__ */ (() => [...new Set(aliases.values())].filter((alias) =>
  alias.includes(" "),
))();
const noise = new Set(
  "a an the for to of please find finding need needs help assistance free near nearby me my local around ayuda gratis cerca mi aide gratuit gratuite pres ajuda gratuito gratuita perto".split(
    " ",
  ),
);
const queries = new Map();
const phrasesByQuery = new WeakMap();
const words = (value) => normalizeSearch(value).split(" ").filter(Boolean);
const prefix = (text, token) => ` ${text}`.includes(` ${token}`);
const whole = (text, token) => ` ${text} `.includes(` ${token} `);
// A completed specific need must not expand to every health/hygiene listing.
// Keep broad aliases above for category exploration and unfinished prefixes.
const specificNeeds = new Map();
for (const group of [
  "meal meals",
  "water agua eau watre",
  "fountain fountains fontaine fontaines bebedero bebederos",
  "dental dentist dentists dentistry",
  "pantry pantries foodbank foodbanks groceries grocery despensa despensas",
  "mental",
  "shower showers ducha duchas douche douches",
  "laundry lavanderia",
  "toilet toilets restroom restrooms bathroom bathrooms toilettes sanisette sanisettes wc sanitaires bano banos",
]) {
  const terms = group.split(" ");
  for (const term of terms) specificNeeds.set(term, terms);
}

// Time language is intent, never evidence of today's opening or availability.
export const searchTimeIntent = query => querySearchTokens(query).time || "";

export function querySearchTokens(query) {
  const key = String(query || "");
  if (!queries.has(key)) {
    if (queries.size >= 64) queries.delete(queries.keys().next().value);
    const parsed = normalizeSearch(key).match(/united states of america\b|united states\b|united kingdom\b|[a-z]{1,2}\d[a-z\d]? \d[abd-hjlnp-uw-z]{2}(?= |$)|\S+/g) || [];
    const timing = parsed.some(term => /^(?:food|water|shelter|hygiene|clothing|health|referral)$/.test(aliases.get(term) || term))
      && /\b(?:today|tonight|now|hoy|ahora|esta noche)\b/.test(parsed.join(" "));
    // Literal provider/address words remain recoverable; only recognized need
    // queries interpret these time phrases. No live availability is inferred.
    const tokens = parsed.filter(token => !noise.has(token) && !(timing && /^(?:today|tonight|now|right|hoy|ahora|esta|noche)$/.test(token)))
      .map(token => [token, aliases.get(token) || token]);
    if (timing) tokens.time = "requested";
    queries.set(key, tokens);
  }
  return queries.get(key);
}

export function resourceSearchText(resource) {
  const types = [resource.category, ...(resource.secondaryCategories || [])];
  const values = [
    resource.name,
    resource.city,
    ...(resource.country === "United States" && resource.city === "New York" ? ["New York City"] : []),
    resource.country,
    resource.region,
    resource.administrativeArea,
    ...(resource.administrativeArea === "Ciudad de México" ? ["CDMX", "Mexico City"] : []),
    resource.address,
    ...(resource.serviceAccess || []).flatMap(route => [route.label, route.address, route.instructions]),
    resource.sourceName,
    resource.summary,
    ...(resource.services || []),
    resource.accessType,
    resource.costNote,
    resource.coverageNote,
    ...(resource.locationPrecision === "contact-only" ? [resource.eligibility, resource.phoneAccess, "phone online contact"] : []),
    resource.kind,
    ...types,
  ];
  const text = normalizeSearch(values.join(" "));
  const tokens = text.split(" ");
  // A street such as Avenida del Refugio is searchable as an address,
  // but translating it into "shelter" would invent a service.
  const serviceWords = words([resource.summary, ...(resource.services || []), resource.accessType, resource.costNote, ...types].join(" "));
  const expanded = serviceWords.map(word => aliases.get(word)).filter(Boolean);
  const singleService = ["hhs-title-x-clinics", "mx-imss-clinics", "paris-drinking-water", "paris-sanisettes"].includes(resource.datasetId);
  // Preserve true multiword aliases before deduplication. “New York” in the
  // source and “City” in a different town must not combine into NYC.
  const phrases = multiwordAliases
    .filter(
      (alias) =>
        whole(text, alias) &&
        values.some((value) => whole(normalizeSearch(value), alias)),
    )
    .join(" | ");
  // Retain the address as an ordered phrase; deduplicate the remaining corpus.
  // The newline is a compact field boundary, compatible with older clients.
  const address = normalizeSearch(resource.address),
    used = new Set(words(address));
  // A compact, derived ranking hint, never a provider claim. Keep contextual
  // mentions searchable; no/not/without contexts do not receive a service boost.
  // This is lexical evidence, not availability or general negation inference.
  const evidence = words([...(types.includes("water") ? ["water"] : []), resource.summary, ...(resource.services || [])]
    .filter((text) => !/\b(no(?![- ]cost\b)|not|without)\b/i.test(text))
    .join(" "));
  const needs = [...new Set(evidence.flatMap((term) => specificNeeds.get(term)?.[0] || []))].join(" ");
  return `${address}\n${[...new Set([...tokens, ...expanded])].filter((token) => !used.has(token)).join(" ")}\n${phrases}\n${needs}\n${searchRegions(resource.address, resource.country).flatMap((code) => [code, ...(stateNames.get(code).includes(" ") ? [] : [stateNames.get(code)])]).join(" ")}${singleService ? "\nscoped" : ""}`;
}

function createSearchMatcher(compileSearch, legacyRegions) {
const fields = new WeakMap();
function prepareResourceSearch(resource) {
  let entry = fields.get(resource);
  if (!entry) {
    const search = resource.search ?? compileSearch(resource);
    const parts = search.split("\n");
    const country = String(resource.country || "").trim();
    const address = parts.length > 1 ? parts[0] : normalizeSearch(resource.address);
    const regions = parts[4] !== undefined ? parts[4].split(" ").filter(Boolean)
      : legacyRegions(resource.address || address, country);
    const place = String(resource.place || "").trim();
    // Sparse older indexes may provide only a display place. Infer its city
    // only when the final comma-separated country is actually known.
    const legacyCity = country && place.toLowerCase().endsWith(`, ${country.toLowerCase()}`)
      ? place.slice(0, -country.length - 2)
      : "";
    // Internal slots keep the compact matcher small. The public preparation
    // helper below still exposes named fields to its existing callers.
    entry = [address, regions, parts[2] ?? null, parts[3] || "",
      normalizeSearch(resource.name), normalizeSearch(resource.city ?? legacyCity),
      normalizeSearch(country), resource.category || resource.categories?.[0],
      resource.categories || [resource.category, ...(resource.secondaryCategories || [])],
      parts.slice(0, 3).join(" ")];
    // Keep place constraints separate from provider names and streets.
    entry[12] = [entry[5], entry[6], ...regions.map(code => stateNames.get(code) || code)];
    if (resource.administrativeArea) entry[12].push(normalizeSearch(resource.administrativeArea));
    if (resource.administrativeArea === "Ciudad de México") entry[12].push("cdmx", "mexico city");
    if (entry[6] === 'united states' && entry[5] === 'new york') entry[12].push('new york city');
    // Use postal components of physical addresses only. A house number
    // at the beginning of the street is never a five-digit postal match.
    entry[13] = resource.kind !== "direct" ? "" :
      (entry[6] === "united states" ? address.match(/\b[a-z]{2} (\d{5})(?: \d{4})?(?: usa| united states)?$/)?.[1]
      : entry[6] === "france" ? address.match(/ (\d{5}) paris(?: france)?$/)?.[1]
      : entry[6] === "mexico" ? address.match(/ (\d{5})(?: mexico)?$/)?.[1]
      : address.match(/ ([a-z]{1,2}\d[a-z\d]? \d[abd-hjlnp-uw-z]{2}|[a-z]\d[a-z] \d[a-z]\d)$/)?.[1]) || "";
    entry[14] = parts[5] === "scoped";
    fields.set(resource, entry);
  }
  return entry;
}

function resourceSearchScore(resource, query) {
  const tokens = Array.isArray(query) ? query : querySearchTokens(query);
  if (!tokens.length) return 0;
  const entry = prepareResourceSearch(resource);
  if (entry[10] === tokens) return entry[11];
  entry[10] = tokens;
  const [address, regions, phrases, needs, name, city, resourceCountry, primary, types, searchText] = entry;
  let score = 0;
  let phrase = phrasesByQuery.get(tokens);
  if (phrase === undefined) {
    phrase = tokens.map(([literal]) => literal).join(" ");
    phrasesByQuery.set(tokens, phrase);
  }
  // Completed water/meal needs require positive service evidence. Keep a
  // literal multiword provider or street phrase searchable as written.
  for (const [literal, alias] of tokens) {
    // For single-purpose official feeds, a program or need in the building
    // name cannot attest to another service (e.g. a Title X site inside WIC).
    if (entry[14] && /^(?:food|water|clothing|shelter|hygiene|health|diaper|wic|referral)$/.test(alias)
        && !types.includes(alias) && !(tokens.length > 1 && (prefix(name, phrase) || prefix(address, phrase)))) return entry[11] = -1;
    const specific = specificNeeds.get(literal);
    const country = countryQualifier(literal);
    const region = tokens.length > 1 && stateCodes.test(literal);
    const regionMatch = tokens.length > 1 && regions.includes(literal);
    const match = /^(wic|health|hygiene)$/.test(alias) ? whole : prefix;
    if (
      (specific && /^(water|meal)$/.test(specific[0]) && !whole(needs, specific[0]) && !(tokens.length > 1 && (prefix(name, phrase) || prefix(address, phrase)))) || (
      country
        ? resourceCountry !== country
        : region
        ? !regionMatch
        : regionMatch ? false
        : /^benefits?$/.test(literal) ? !/\b(?:wic|snap|benefits?)\b/.test(searchText)
        : literal.includes(" ")
        ? !whole(address || searchText, literal)
        : specific
        ? !specific.some((term) => whole(searchText, term))
        : !match(searchText, literal) &&
          !(alias.includes(" ")
            ? whole(phrases ?? searchText, alias)
            : match(searchText, alias)))
    ) {
      return entry[11] = -1;
    }
    score +=
      country || regionMatch ? 24
        : specific
        ? whole(needs, specific[0]) ? 40 : whole(name, literal) ? 16 : 10
        : primary === alias
        ? alias === "food" && /\b(?:wic|snap)\b/.test(searchText) && !whole(needs,"meal") && !whole(needs,"pantry") && !tokens.some(([term]) => /^(?:wic|snap|benefits?)$/.test(term)) ? 5 : 40
        : types.includes(alias)
          ? 30
          : city === literal || resourceCountry === literal
            ? 24
            : whole(name, literal)
              ? 16
              : whole(searchText, literal)
                ? 10
                : prefix(name, literal)
                  ? 8
                  : 2;
  }
  // Whole multiword names and places beat coincidental combinations of words.
  score += name === phrase ? 88 : whole(name, phrase) ? 8 : 0;
  if (
    [city, resourceCountry].some(
      (place) =>
        place &&
        tokens.every(
          ([literal, alias]) =>
            prefix(place, literal) ||
            whole(place, alias) ||
            countryQualifier(literal) === resourceCountry ||
            (tokens.length > 1 && regions.includes(literal)) ||
            specificNeeds.has(literal) ||
            types.includes(alias),
        ) &&
        place.split(" ").every((token) =>
          tokens.some(
            ([literal, alias]) =>
              literal === token || whole(alias, token),
          ),
        ),
    )
  )
    score += 40 + (resource.kind === "direct" && tokens.some(([, alias]) => types.includes(alias)) ? 12 : 0);
  if ((tokens.length > 1 || /\d/.test(phrase)) && prefix(address, phrase))
    score += 32;
  return entry[11] = score;
}

return { prepare: prepareResourceSearch, score: resourceSearchScore };
}

// The directory receives compact, generated records. Its self-contained bundle
// can omit raw catalog preparation and still read older compact index releases.
export function createIndexedSearchMatcher() {
  return createSearchMatcher(() => "", (address, country) =>
    normalizeSearch(country) === "united states"
      ? [address.match(/(?:^| )([a-z]{2}) +\d{5}(?: |$)/)?.[1]].filter(Boolean) : []);
}
// Optional build-time terms accelerate the globe. Keep them out of public
// records, and always retain the local compiler for live and offline data.
const preparedText = new WeakMap();
export function primeFinderTerms(records, snapshot, release) {
  if (!release || snapshot?.release !== release || !Array.isArray(snapshot.terms) ||
      records.length !== snapshot.terms.length || snapshot.terms.some(text => typeof text !== "string")) return false;
  records.forEach((record, index) => preparedText.set(record, snapshot.terms[index]));
  return true;
}
const sourceMatcher = /* @__PURE__ */ createSearchMatcher(
  record => preparedText.get(record) ?? resourceSearchText(record), searchRegions);
export const prepareResourceSearch = (resource) => {
  const [address, regions, phrases, needs, name, city, country, primary, types, text, query, score] = sourceMatcher.prepare(resource);
  return { address, regions, phrases, needs, name, city, country, primary, types, text, query, score };
};
export const resourceSearchScore = (resource, query) => sourceMatcher.score(resource, query);
export const searchGeographyChoices = (resourceList, query) => geographyChoicesForSource(resourceList, query);

// UI guidance uses only explicit city evidence among the already filtered
// results. It never picks a default country or overrides a manual location.
function geographyChoicesForSource(resourceList, query) {
  const tokens = querySearchTokens(query);
  const city = tokens.filter(([literal, alias]) => !specificNeeds.has(literal)
    && !["food", "water", "shelter", "hygiene", "clothing", "health", "referral"].includes(alias))
    .map(([literal]) => literal).join(" ");
  if (!city) return [];
  const places = new Map();
  for (const resource of resourceList) {
    const entry = sourceMatcher.prepare(resource);
    if ((entry[5] !== city && entry[6] !== city) || !entry[6] || sourceMatcher.score(resource, tokens) < 0) continue;
    places.set(entry[6], entry[6] === city ? { city: resource.country, country: resource.country, countryMatch: true } : { city: resource.city || resource.place?.slice(0, -(String(resource.country).length + 2)), country: resource.country });
  }
  return places.size < 2 ? [] : [...places.values()].sort((a, b) => a.country.localeCompare(b.country));
}

// A separately entered place constrains geographic fields, never incidental
// mentions in service descriptions, provider names, or unrelated street names.
export function resourceMatchesManualPlace(resource, place, prepared) {
  const tokens=querySearchTokens(place);
  if(!tokens.length)return true;
  const entry = prepared || sourceMatcher.prepare(resource);
  const regions = entry[1], country = entry[6], places = entry[12], postal = entry[13];
  return tokens.every(([literal,alias])=>{
    if (/^\d{1,5}$/.test(literal)) return postal.startsWith(literal);
    if (postal && (whole(postal, literal) || postal.replace(' ', '') === literal)) return true;
    const qualified=countryQualifier(literal);
    if(qualified)return qualified===country;
    if(regions.includes(literal))return true;
    return places.some(value=>literal.includes(' ')?whole(value,literal):prefix(value,literal)||whole(value,alias));
  });
}
