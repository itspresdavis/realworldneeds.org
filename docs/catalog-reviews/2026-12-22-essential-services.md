# Essential services review, 22 December 2026

The review started with 6,137 public listings. The release adds 4,567 direct service records and one WIC office, and places 452 existing listings on hold. The 10,253 published listings include 10,039 direct services without closure flags, 35 existing closure notices and 179 finders or networks. The check used the public sources below. No one was contacted to confirm capacity, opening days, inventory or appointments. Existing review dates and closure warnings stay attached to their records.

| Source | Reviewed candidates | New listings | Free access |
| --- | ---: | ---: | --- |
| IMSS-Bienestar | 6,917 clinics | 3,316 | People without social security coverage in participating states |
| Eau de Paris | 1,323 assets | 860 | Public drinking water |
| Ville de Paris | 611 facilities | 388 | Free public Sanisettes |
| Central Union Mission | 3 service sites | 3 | Men's shelter intake and family essentials at separate addresses |

## Clinics in Mexico

The [clinic finder](https://www.imssbienestar.gob.mx/02_ubica_clinica.html) provided 24,492 postal lookups across 63 available files under `assets/json/clinicas_cp/clinicas_cp_XX.json`. These are multiple ways of finding a clinic. Collapse on CLUES and compare addresses and clinic coordinates across lookups. Exclude the two prior Baja California clinics. The last column in the source tuples is one search code that returns the site. The displayed postal code comes from the clinic.

Use only clinic latitude and longitude. Check state code, a single municipality for the clinic postal code and a [GeoNames postal reference](https://download.geonames.org/export/zip/MX.zip) within one kilometer for 3,157 clinics. Another 159 also match the exact normalized settlement name and postal code, with an independent postal reference within two kilometers. Municipality names and distance checks use [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The postal reference is an approximate check on geography. It does not verify a building entrance. Require a named street, locality, usable posted time range and distinct site at least 60 meters from another selected clinic. Exclude ambiguous or specialized candidates. Keep only plausible ten-digit, non-shared phone numbers from the finder. No clinic schedule is inferred from a time range. Check [the program's free-care and registration rules](https://registro.imssbienestar.gob.mx/) before refreshing.

## Paris

[Fontaines à boire](https://opendata.paris.fr/explore/dataset/fontaines-a-boire/) was updated on 21 December. Require a numbered Paris arrondissement, a street or park, availability marked OUI and no unavailability flags. Exclude cemetery sites. The [operator describes free water access](https://www.eaudeparis.fr/ou-trouver-de-leau-paris).

[Toilettes publiques](https://opendata.paris.fr/explore/dataset/sanisettesparis/) was updated on 22 December. Accept only Sanisettes marked En service with standard posted hours. The [city documents free access](https://www.paris.fr/pages/les-toilettes-publiques-a-paris-27216). Keys derive from the arrondissement and normalized address because there is no stable fixture ID in the export. Check relocations before refreshing.

Within each Paris service type, keep one stop per address and omit further candidates within 35 meters of a selected stop. Each adapted collection is separately available from the sources page under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Retain the publisher, license and changes on redistribution.

## Washington and Arlington

[Central Union Mission](https://www.missiondc.org/get-help/) publishes the no-payment policy, walk-in hours, services and phone numbers. The shelter and the existing Title X health clinic at the same address have different providers, services and access instructions. They are separate service listings. Family assistance includes job support and service referrals. Only the men's shelter lists overnight intake.

## Review of existing sources

The New York WIC directory matched all 293 published site names and addresses. The 12 Massachusetts directory pages yielded 94 offices, including South Dennis. Match moved offices to existing IDs. Correct Leominster and Roslindale addresses and the Malden postal code. Hold eight unpublished state entries for review.

For Trussell, use the official finder as a safety check on existing listings only. There is no bulk republication of revised source data or addition of new UK sites. The comparison used 1,399 distinct records across 140 pages with consistent totals and a repeated first page. The original source snapshot and dates remain intact. A publication hold keeps the information in Supabase for review without including it in the public export.

| First reason for a UK hold | Count |
| --- | ---: |
| No longer matched to a public record | 14 |
| Changed collection status | 265 |
| Address or coordinates changed | 16 |
| Referral instructions changed | 6 |
| Site name changed, including holiday notices | 32 |
| Changed contact email, phone or provider link | 100 |
| Staff, warehouse or ambiguous access | 11 |

Of the 929 remaining listings, 35 retain the same source-reported closure notice. Exclude those from the direct-service filter and totals. Check current arrangements with the provider. An unmatched ID alone does not establish a permanent closure.

## Release checks

Run `node scripts/validate-data.mjs`, `npm run build`, `node scripts/check-static-scale.mjs` and `node --test tests/expanded-essential-services.test.js tests/search*.test.js`. The map terms are generated from the directory index and accepted only for the same source release. Public search runs locally. No search text or location accompanies the terms request.

Use the existing reviewed insert-only import for new IDs. Never overwrite a withheld row on refresh. Verify all published public records with `npm run catalog:verify` and compare the live domains, commit and deployment with `npm run verify:production` after promotion.
