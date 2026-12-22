import clinics from './generated/mx-primary-care.js';
import fountains from './generated/paris-drinking-water.js';
import toilets from './generated/paris-sanisettes.js';

const lastChecked = '2026-12-22';
const clinicFinder = 'https://www.imssbienestar.gob.mx/02_ubica_clinica.html';
const registration = 'https://registro.imssbienestar.gob.mx/';
const water = 'https://opendata.paris.fr/explore/dataset/fontaines-a-boire/';
const hygiene = 'https://opendata.paris.fr/explore/dataset/sanisettesparis/';
const mission = 'https://www.missiondc.org/get-help/';
const odbl = 'Adapted by RWN under ODbL 1.0. https://opendatacommons.org/licenses/odbl/1-0/';
const snapshot = { mode: 'reviewed-snapshot', auditedAt: lastChecked, updateFrequency: 'Fixed snapshot. Review the source and changes before each import.' };
const municipal = { ...snapshot, mode: 'reviewed-open-data-snapshot', reuseBasis: odbl + ' Filtered locations and normalized addresses. Download the adapted data separately from the source ledger.' };

export const essentialSources = [
  {
    ...snapshot, id: 'mx-imss-clinics', title: 'IMSS-Bienestar community clinics', owner: 'IMSS-Bienestar, Government of Mexico',
    sourceUrl: clinicFinder, dataUrl: registration, recordCount: clinics.length, sourceParsedRecordsAtAudit: 6917, excludedForPublicationAtAudit: 6917 - clinics.length,
    accessStandard: 'Free care for people without social security coverage in participating states. One location per CLUES identifier. Only named streets with a matching postal municipality and nearby postal reference qualify.',
    fields: ['CLUES clinic identifier', 'clinic coordinates', 'clinic name and address', 'published time range', 'non-shared phone where available', 'postal municipality'],
    reuseBasis: 'Selected public clinic facts and RWN descriptions. Postal municipality names and proximity checks adapted from GeoNames https://www.geonames.org/ under CC BY 4.0 https://creativecommons.org/licenses/by/4.0/.'
  },
  {
    ...municipal, id: 'paris-drinking-water', title: 'Fontaines à boire', owner: 'Eau de Paris', sourceUrl: water,
    dataUrl: 'https://www.eaudeparis.fr/ou-trouver-de-leau-paris', sourceUpdatedAt: '2026-12-21',
    recordCount: fountains.length, sourceReportedRecordsAtAudit: 1323, sourceParsedRecordsAtAudit: 1323, excludedForPublicationAtAudit: 1323 - fountains.length,
    accessStandard: 'Free public drinking water in Paris. Only fountains marked available without outage flags. Excludes cemetery sites and duplicate stops. Flow and park access can change.',
    fields: ['asset ID', 'street or park', 'arrondissement', 'coordinates', 'availability at review']
  },
  {
    ...municipal, id: 'paris-sanisettes', title: 'Toilettes publiques · Sanisettes', owner: 'Ville de Paris', sourceUrl: hygiene,
    dataUrl: 'https://www.paris.fr/pages/les-toilettes-publiques-a-paris-27216', sourceUpdatedAt: '2026-12-22',
    recordCount: toilets.length, sourceReportedRecordsAtAudit: 611, sourceParsedRecordsAtAudit: 611, excludedForPublicationAtAudit: 611 - toilets.length,
    accessStandard: 'Only free Sanisettes marked in service with standard published hours. Other toilet types, uncertain hours and duplicate stops are excluded.',
    fields: ['street', 'arrondissement', 'coordinates', 'posted hours', 'reduced mobility access', 'service status at review']
  },
  {
    ...snapshot, id: 'central-union-mission', title: 'Emergency shelter and family assistance', owner: 'Central Union Mission',
    sourceUrl: mission, recordCount: 3, accessStandard: 'Free shelter intake for men and two separate walk-in sites for family essentials. Availability varies.',
    fields: ['operating address', 'intake and eligibility', 'walk-in hours', 'phone'], reuseBasis: 'Public facts from the provider’s Get Help page with original service descriptions.'
  }
];

const exact = { kind: 'direct', locationPrecision: 'exact', lastChecked, secondaryCategories: [] };
const paris = { ...exact, country: 'France', city: 'Paris', region: 'Europe', costModel: 'free', sourceKind: 'Paris Open Data' };
const familySites = [
  ['dc-family', 'Comprehensive Family Resource Center', 'Washington', '3194 Bladensburg Rd NE, Suite B, Washington, DC 20018', '(202) 745-7118 ext. 500', 'Thursdays, 10 am to noon. Bring ID if you have it.'],
  ['nova', 'Mission NOVA', 'Arlington', '5401 7th Rd S, Arlington, VA 22204', '(703) 975-6584', 'Tuesdays and Fridays, noon to 3 pm.']
];

function missionSite(id, name, city, address, phone, hours, shelter = false) {
  const services = shelter ? ['Men’s overnight shelter', 'Showers', 'Meals'] : ['Clothing', 'Food', 'Social service referrals', 'Job support'];
  const types = shelter ? ['shelter', 'food', 'hygiene'] : ['clothing', 'food', 'referral'];
  const eligibility = shelter ? 'Overnight shelter intake is for men. Beds are first come, first served.' : 'For families, women and caregivers seeking essentials. Ask staff for help if you lack documents.';
  const summary = shelter ? 'Walk in for men’s emergency shelter intake, showers and meals. Arrive early because space is limited.' : 'Pick up food, clothing and essentials during walk-in hours. Ask staff for help finding work or connecting with social services.';
  return {
    id: 'central-union-' + id, sourceRecordId: id, datasetId: 'central-union-mission', name, city, address, phone, hours, eligibility, summary,
    country: 'United States', region: 'North America', kind: 'direct', locationPrecision: 'address', lat: null, lng: null,
    category: types[0], secondaryCategories: types.slice(1), services, accessType: 'Walk-in', lastChecked,
    costModel: 'free-eligible', costNote: shelter ? 'Free men’s shelter intake, showers and meals' : 'Free food, clothing and support for families',
    availabilityNote: 'Call ahead about space or supplies and holiday hours.',
    sourceName: 'Central Union Mission', sourceKind: 'Service provider', sourceUrl: mission,
    verificationMethod: 'Reviewed provider instructions, free access and operating addresses.',
    sourceDetail: 'The provider lists this location, walk-in times, contact and free services on its Get Help page.',
    serviceAccess: [{ id: 'visit', label: shelter ? 'Men’s shelter intake' : 'Family essentials', categories: types, mode: 'walk-in', instructions: summary, eligibility, hours, address, sourceUrl: mission, reviewedAt: lastChecked }]
  };
}

export const essentialServices = [
  missionSite('shelter', 'Central Union Mission — Men’s Emergency Shelter', 'Washington', '65 Massachusetts Ave NW, Washington, DC 20001', '(202) 745-7118', 'Shelter intake daily at 3 pm. Lunch at 12:30 pm and dinner at 5 pm.', true),
  ...familySites.map(site => missionSite(...site)),
  ...clinics.map(([code, lat, lng, name, city, administrativeArea, address, time, phone, lookup]) => ({
    ...exact, id: 'mx-' + code.toLowerCase(), sourceRecordId: code, datasetId: 'mx-imss-clinics',
    name: 'IMSS-Bienestar — ' + name, city, administrativeArea, country: 'Mexico', region: 'North America', address, lat, lng,
    ...(phone ? { phone: '+52 ' + phone.slice(0,3) + ' ' + phone.slice(3,6) + ' ' + phone.slice(6) } : {}),
    category: 'health', services: ['Medical assessment'], accessType: 'Clinic intake',
    costModel: 'free-eligible', costNote: 'Free care for people without social security coverage',
    eligibility: 'For people without social security coverage. Check registration and ID requirements with IMSS-Bienestar.',
    summary: 'Ask this clinic about a medical assessment. Confirm your eligibility and the care you need before traveling.',
    hours: time.replace('-', '–') + ' local time. The finder does not specify operating days.',
    availabilityNote: 'Confirm intake days, appointments and medicine availability with the provider.',
    sourceName: 'IMSS-Bienestar', sourceKind: 'Mexican public health service', sourceUrl: clinicFinder,
    verificationMethod: 'Official clinic finder and eligibility review with a postal location check.',
    sourceDetail: 'CLUES ' + code + '. Enter ' + lookup + ' in the finder to check the clinic. Eligibility at ' + registration + ' Municipality from GeoNames (https://www.geonames.org/, CC BY 4.0).'
  })),
  ...fountains.map(([sourceRecordId, lat, lng, street, postal]) => ({
    ...paris, id: 'paris-water-' + sourceRecordId, sourceRecordId, datasetId: 'paris-drinking-water', sourceUpdatedAt: '2026-12-21',
    name: 'Drinking fountain — ' + street, address: street + ', ' + postal + ' Paris, France', lat, lng,
    category: 'water', services: ['Drinking water', 'Bottle refill'], accessType: 'Public drinking fountain', costNote: 'Free drinking water',
    summary: 'Drink water or refill a bottle at this public fountain. Use the map pin to find it along the street or path.',
    availabilityNote: 'Water flow can stop for frost or maintenance. Park gates may close at night.',
    sourceName: 'Eau de Paris', sourceUrl: water, verificationMethod: 'Checked the asset status and the operator’s free water policy.',
    sourceDetail: 'Eau de Paris, Fontaines à boire, asset ' + sourceRecordId + '. Marked available at review. ' + odbl
  })),
  ...toilets.map(([sourceRecordId, lat, lng, street, postal, time, accessible]) => ({
    ...paris, id: 'paris-wc-' + sourceRecordId, sourceRecordId, datasetId: 'paris-sanisettes', sourceUpdatedAt: '2026-12-22',
    name: 'Public toilet — ' + street, address: street + ', ' + postal + ' Paris, France', lat, lng,
    category: 'hygiene', services: ['Public restroom', ...(accessible ? ['Reduced mobility access'] : [])],
    accessType: 'Public Sanisette', costNote: 'Free public toilet', hours: time === '24/24h' ? 'Listed for 24-hour access.' : 'Posted hours ' + time.replaceAll('h', ':') + ' local time.',
    summary: 'Use this self-cleaning street toilet without a fee.' + (accessible ? ' The city lists access for people with reduced mobility.' : ''),
    availabilityNote: 'Check the door indicator. Cleaning and repairs can temporarily prevent access.',
    sourceName: 'Ville de Paris', sourceUrl: hygiene, verificationMethod: 'Checked facility type, service status, hours and city fee policy.',
    sourceDetail: 'Ville de Paris, Toilettes publiques. Sanisette listed in service at review. ' + odbl
  }))
];
