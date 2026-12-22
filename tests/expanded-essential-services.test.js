import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resources } from '../src/data/resources.js';
import { essentialServices, essentialSources } from '../src/data/essential-services.js';
import { validateServiceAccess } from '../src/utils/service-access.js';
import { sourceClosureNotice } from '../src/utils/source-status.js';
import { createIndexedSearchMatcher, primeFinderTerms, querySearchTokens, resourceMatchesManualPlace, resourceSearchScore } from '../src/utils/search.js';
import { validateResourceLocation } from '../src/utils/resource-location.js';

const names = new Set(essentialSources.map(s => s.id));
const added = resources.filter(r => names.has(r.datasetId));
const json = async name => JSON.parse(await readFile(new URL('../dist/data/' + name + '.json', import.meta.url), 'utf8'));
const index = await json('search-index');
const matcher = createIndexedSearchMatcher();

test('10,000 direct services remain after excluding finders and all published closure flags', () => {
  assert.ok(resources.filter(r => r.kind === 'direct' && !sourceClosureNotice(r)).length > 10000);
  assert.equal(essentialServices.length, 4567);
  assert.deepEqual(new Set(added.flatMap(r => [r.category, ...r.secondaryCategories])),
    new Set(['food', 'water', 'health', 'shelter', 'hygiene', 'clothing', 'referral']));
  for (const source of essentialSources) {
    const rows = essentialServices.filter(r => r.datasetId === source.id);
    assert.equal(source.recordCount, rows.length);
    assert.equal(new Set(rows.map(r => r.sourceRecordId)).size, rows.length);
    assert.equal(new Set(rows.map(r => r.address)).size, rows.length);
    if (source.id.startsWith('paris-')) assert.equal(new Set(rows.map(r => r.lat + ',' + r.lng)).size, rows.length);
  }
  for (const row of added) {
    assert.equal(row.kind, 'direct');
    assert.ok(['free','free-eligible'].includes(row.costModel));
    assert.equal(validateResourceLocation(row), null);
    assert.equal(validateServiceAccess(row), null);
    assert.match(row.sourceUrl, /^https:\/\//);
    assert.ok(row.sourceDetail && row.verificationMethod && row.lastChecked);
  }
});

test('clinic identities, directions and eligibility remain separate from postal lookups', () => {
  const rows = added.filter(r => r.datasetId === 'mx-imss-clinics');
  const existing = new Set(resources.filter(r => r.datasetId === 'imss-bienestar-reviewed-clinics').map(r => r.sourceRecordId));
  for (const r of rows) {
    assert.ok(!existing.has(r.sourceRecordId));
    assert.match(r.sourceRecordId, /^[A-Z]{2}IMB\d{6}$/);
    assert.ok(r.lat >= 14 && r.lat < 33 && r.lng > -119 && r.lng < -86);
    assert.equal(r.costModel, 'free-eligible');
    assert.match(r.eligibility, /without social security coverage/);
    assert.ok(!r.schedule);
    if (r.phone) assert.match(r.phone, /^\+52 [2-9]\d{2} \d{3} \d{4}$/);
  }
});

test('the optional map accelerator only accepts complete terms from the same release', async () => {
  const [manifest, terms] = await Promise.all([json('release'),json('finder-terms')]);
  assert.equal(primeFinderTerms(resources, terms, 'prior'), false);
  assert.equal(primeFinderTerms(resources, {...terms, terms: terms.terms.slice(1)}, manifest.release), false);
  assert.deepEqual(index.records.map(r => r.id), resources.map(r => r.id));
  assert.deepEqual(terms.terms, index.records.map(r => r.search));
  assert.equal(primeFinderTerms(resources, terms, manifest.release), true);
  assert.equal(resources.some(row => Object.hasOwn(row,'search')), false);
});

for (const [query, place, expected] of [
  ['agua', '75011', 50], ['toilettes','Paris',388], ['WC','75011',27],
  ['clínica','22850',1], ['shelter','Washington DC',1],
  ['shelter', 'Hidalgo', 0], ['pañales','Ixmiquilpan',0],
]) test('map and directory match evidence for ' + query + ' in ' + place, () => {
  const tokens = querySearchTokens(query+' '+place);
  const matches = (records, score) => records.filter(r => resourceMatchesManualPlace(r, place) && score(r, tokens) >= 0).map(r => r.id);
  const result = matches(resources,resourceSearchScore);
  assert.equal(result.length,expected);
  assert.deepEqual(matches(index.records,matcher.score),result);
});

test('both Paris extracts are independently downloadable, attributed and complete', async () => {
  for (const name of ['paris-sanisettes','paris-drinking-water']) {
    const data = await json(name);
    assert.match(data.source.reuseBasis, /ODbL 1.0/);
    assert.deepEqual(data.records.map(r => r.id), added.filter(r => r.datasetId === name).map(r => r.id));
  }
});
