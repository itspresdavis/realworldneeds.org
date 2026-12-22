# Essential services review, 22 December 2026

The release adds 4,408 direct service records to the 6,137 published entries. The check used the public sources below. No one was contacted to confirm capacity, opening days, inventory or appointments. Existing review dates and closure warnings stay attached to their records.

| Source | Reviewed candidates | New listings | Free access |
| --- | ---: | ---: | --- |
| IMSS-Bienestar | 6,917 clinics | 3,157 | People without social security coverage in participating states |
| Eau de Paris | 1,323 assets | 860 | Public drinking water |
| Ville de Paris | 611 facilities | 388 | Free public Sanisettes |
| Central Union Mission | 3 service sites | 3 | Men's shelter intake and family essentials at separate addresses |

## Clinics in Mexico

The [clinic finder](https://www.imssbienestar.gob.mx/02_ubica_clinica.html) provided 24,492 postal lookups across 63 available files under `assets/json/clinicas_cp/clinicas_cp_XX.json`. These are multiple ways of finding a clinic. Collapse on CLUES and compare addresses and clinic coordinates across lookups. Exclude the two prior Baja California clinics. The last column in the source tuples is one search code that returns the site. The displayed postal code comes from the clinic.

Use only clinic latitude and longitude. Check state code, a single municipality for the clinic postal code and a [GeoNames postal reference](https://download.geonames.org/export/zip/MX.zip) within one kilometer. Municipality names and distance checks use [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The postal reference is an approximate check on geography. It does not verify a building entrance. Require a named street, locality, usable posted time range and distinct site at least 60 meters from another selected clinic. Exclude ambiguous or specialized candidates. Keep only plausible ten-digit, non-shared phone numbers from the finder. No clinic schedule is inferred from a time range. Check [the program's free-care and registration rules](https://registro.imssbienestar.gob.mx/) before refreshing.

## Paris

[Fontaines à boire](https://opendata.paris.fr/explore/dataset/fontaines-a-boire/) was updated on 21 December. Require a numbered Paris arrondissement, a street or park, availability marked OUI and no unavailability flags. Exclude cemetery sites. The [operator describes free water access](https://www.eaudeparis.fr/ou-trouver-de-leau-paris).

[Toilettes publiques](https://opendata.paris.fr/explore/dataset/sanisettesparis/) was updated on 22 December. Accept only Sanisettes marked En service with standard posted hours. The [city documents free access](https://www.paris.fr/pages/les-toilettes-publiques-a-paris-27216). Keys derive from the arrondissement and normalized address because there is no stable fixture ID in the export. Check relocations before refreshing.

Within each Paris service type, keep one stop per address and omit further candidates within 35 meters of a selected stop. Each adapted collection is separately available from the sources page under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Retain the publisher, license and changes on redistribution.

## Washington and Arlington

[Central Union Mission](https://www.missiondc.org/get-help/) publishes the no-payment policy, walk-in hours, services and phone numbers. The shelter and the existing Title X health clinic at the same address have different providers, services and access instructions. They are separate service listings. Family assistance includes job support and service referrals. Only the men's shelter lists overnight intake.

## Release checks

Run `node scripts/validate-data.mjs`, `npm run build`, `node scripts/check-static-scale.mjs` and `node --test tests/expanded-essential-services.test.js tests/search*.test.js`. The map terms are generated from the directory index and accepted only for the same source release. Public search runs locally. No search text or location accompanies the terms request.

Use the existing reviewed insert-only import for new IDs. Never overwrite a withheld row on refresh. Verify all published public records with `npm run catalog:verify` and compare the live domains, commit and deployment with `npm run verify:production` after promotion.
