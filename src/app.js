import { siteFooter } from './utils/site-footer.js';
import { resolveSearchIntent, resourceMatchesIntent } from "./utils/search-intent.js";
import { mountSearchIntentControls } from "./utils/search-intent-controls.js";
import { serviceActions, serviceAccessSummary, serviceAccessNotice } from "./utils/service-access.js";
import { escapeHtml, safeExternalUrl } from "./utils/html.js";
import { searchGeographyChoices, primeFinderTerms } from "./utils/search.js";
import { isMappableSite } from "./utils/map-precision.js";
import { isContactOnly, hasMapCoordinates, contactOnlyLabel, contactOnlyNotice } from "./utils/resource-location.js";
import { rankFinderRecords } from "./utils/finder-ranking.js";
import { warmSearchIndex } from "./utils/search-warmup.js";
import { phoneMarkup } from "./utils/phone.js";
import { loadGlobeEngine } from "./utils/globe-engine.js";
let THREE, createGlobeSurface, createGlobePointLayer, replaceGlobePointResources, updateGlobePointLayer;
import { globeHasMotion, globePointVisible, frameBufferMatches } from "./utils/globe-rendering.js";
import { clusterProjectedEntries } from "./utils/globe-clustering.js";
import { categories, resourceTypes, resources as catalog, trustPrinciples } from "./data/resources.js";
import { freeAccessLabel, freeAccessModels } from "./data/free-access.js";
import { sourceClosureMarkup, availabilityInstructions } from "./utils/source-status.js";
import { fetchNearbyUsdaSites, fetchUsdaActiveCount } from "./data/live-sources.js";
import {
  cameraDistanceForSphere,
  createInitialTypeSet,
  distanceKm,
  featureGlobeView,
  formatResourcePlace,
  isExactServiceSite,
  matchesResource,
  normalizeLongitude,
  rankResourcesForLocation,
  resourceDistanceKm,
  resourceSearchScore,
  toRad
} from "./utils/geo.js";
import {
  classifyGlobeDragIntent,
  globeViewProfile,
  pinchZoom,
  pointPickThresholdWorld
} from "./utils/gesture.js";
import { classifyWheelIntent, wheelZoomFactor } from "./utils/globe-zoom.js";
import {
  clearResourceFromUrl,
  privateResourceUrl,
  resourceIdFromUrl,
  SAVED_RESOURCES_KEY,
  readSavedResources,
  setResourceSaved,
  clearSavedResources,
  RESOURCE_TOPICS_KEY
} from "./utils/privacy.js";

// Keep raw coordinates in the source export. The finder, including postal
// search and nearby ranking, sees only points that passed the same map review.
const resources = catalog.map(site => hasMapCoordinates(site) && !isMappableSite(site)
  ? { ...site, lat: null, lng: null }
  : site);
const DEFAULT_RESOURCE = null;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const MIN_GLOBE_ZOOM = 0.82;
// Returned when the globe has no camera yet, so callers treat the point as
// behind the sphere and simply skip drawing instead of guessing a position.
const OFFSCREEN_POINT = Object.freeze({ x: -1e6, y: -1e6, z: -1 });

// The map only claims the wheel after the visitor has actually used it, so a
// first-time reader scrolling down the page is never interrupted.
let globeEngaged = false;
function markGlobeEngaged() {
  globeEngaged = true;
  searchOriented = false;
  globeStageElement?.classList.add("is-engaged");
  wakeGlobe();
}

// Zooming toward the pointer keeps the place under the cursor pinned, which is
// what makes deep zoom feel like a map rather than a slideshow of scales.
function zoomTowardPointer(factor, clientX, clientY) {
  wakeGlobe();
  const maximum = maxGlobeZoom();
  const previousTargetZoom = state.targetZoom;
  const nextZoom = Math.max(MIN_GLOBE_ZOOM, Math.min(maximum, previousTargetZoom * factor));
  const anchor = clientX === undefined ? null : globeCoordinateAtClientPoint(clientX, clientY);
  state.targetZoom = nextZoom;
  if (!anchor) return;
  // Nudge the rotation so the anchored coordinate drifts toward the centre in
  // proportion to how much closer the camera moved.
  const pull = Math.max(0, Math.min(0.62, (nextZoom / Math.max(0.0001, previousTargetZoom) - 1) * 1.35));
  if (pull <= 0.001) return;
  const lonGap = normalizeLongitude(anchor.lng - state.rotationLon);
  const latGap = anchor.lat - state.rotationLat;
  state.rotationLon = normalizeLongitude(state.rotationLon + lonGap * pull);
  state.rotationLat = clampGlobeLatitude(state.rotationLat + latGap * pull);
  state.targetLon = null;
  state.targetLat = null;
  state.velocityLon = 0;
  state.velocityLat = 0;
}

function maxGlobeZoom() {
  return window.innerWidth <= 600 ? 8.0 : 12.0;
}

// Latitude is clamped short of the poles so the horizon never flips over, but
// far enough to reach Arctic and Antarctic services.
const MAX_GLOBE_LATITUDE = 82;
function clampGlobeLatitude(value) {
  return Math.max(-MAX_GLOBE_LATITUDE, Math.min(MAX_GLOBE_LATITUDE, value));
}

// Resolves a viewport point to the coordinate under it. Returns null when the
// ray misses the globe, so callers can fall back to plain centred zoom.
function globeCoordinateAtClientPoint(clientX, clientY) {
  if (!globeRenderer || !globeCamera || !globeWorld || !globeSurface) return null;
  const rect = globeRenderer.domElement.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  globePointerNdc.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  globeWorld.updateMatrixWorld(true);
  globeCamera.updateMatrixWorld(true);
  globeRaycaster.setFromCamera(globePointerNdc, globeCamera);
  const hit = globeRaycaster.ray.intersectSphere(globeUnitSphere, globeProjectionVector);
  if (!hit) return null;
  globeInverseWorldMatrix.copy(globeWorld.matrixWorld).invert();
  globeProjectionVector.applyMatrix4(globeInverseWorldMatrix).normalize();
  return {
    lat: Math.asin(THREE.MathUtils.clamp(globeProjectionVector.y, -1, 1)) * 180 / Math.PI,
    lng: Math.atan2(globeProjectionVector.x, globeProjectionVector.z) * 180 / Math.PI
  };
}

function initialResultCount() {
  if (window.matchMedia("(max-width: 600px)").matches) return 5;
  if (window.matchMedia("(max-width: 900px)").matches) return 6;
  return 8;
}

function loadSavedResources() {
  try {
    const ids = new Set([...readSavedResources()].filter((id) => resources.some((resource) => resource.id === id)));
    state.savedStorageUnavailable = false;
    return ids;
  } catch {
    state.savedStorageUnavailable = true;
    // Keep only the last successfully read in-memory list. Never rewrite a
    // failed read as an empty persisted list or claim this snapshot is current.
    return new Set(state.savedIds);
  }
}

const requestedResource = resourceIdFromUrl(window.location.href);
const initialResource = resources.some((resource) => resource.id === requestedResource) ? requestedResource : null;
const FINDER_HISTORY_KEY = "rwnFinder";
const FINDER_QUERY_LIMIT = 180;
const initialFinderHistory = window.history.state?.[FINDER_HISTORY_KEY] || null;

function sanitizeFinderQuery(value) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, FINDER_QUERY_LIMIT);
}

function finderTypesFromHistory(value) {
  if (!Array.isArray(value)) return createInitialTypeSet();
  const types = value.filter((type) => resourceTypes.includes(type));
  return new Set(types);
}

function finderAccessFromHistory(value) {
  return ["all", "direct", "discovery"].includes(value) ? value : "all";
}

if (requestedResource && new URL(window.location.href).searchParams.has("resource")) {
  window.history.replaceState({}, "", privateResourceUrl(window.location.href, requestedResource));
}

let cancelPendingSearch = () => {};
let hasPendingSearch = () => false;
let refreshSearchPreparation = () => {};
let finderIntentControls;

const state = {
  query: sanitizeFinderQuery(initialFinderHistory?.query),
  place: sanitizeFinderQuery(initialFinderHistory?.place),
  viewMode: "aid",
  accessMode: finderAccessFromHistory(initialFinderHistory?.accessMode),
  activeTypes: finderTypesFromHistory(initialFinderHistory?.activeTypes),
  selectedId: initialResource || (resources.some((resource) => resource.id === initialFinderHistory?.selectedId) ? initialFinderHistory.selectedId : null),
  filtered: resources,
  mapSites: [],
  liveResources: [],
  liveSourceStatus: "idle",
  liveSourceError: "",
  liveNearbyAvailable: 0,
  liveNationalCount: null,
  userLocation: null,
  userLocationAccuracy: null,
  userCountry: null,
  locationRecovery: "",
  locationRetryAvailable: false,
  rotationLon: -90,
  rotationLat: 26,
  targetLon: null,
  targetLat: null,
  zoom: 1,
  targetZoom: 1,
  dragging: false,
  touching: false,
  pointerX: 0,
  pointerY: 0,
  pointerStartX: 0,
  pointerStartY: 0,
  pointerMoved: false,
  pinching: false,
  velocityLon: 0,
  velocityLat: 0,
  autoRotate: false,
  interactionUntil: 0,
  landRings: [],
  countryFeatures: [],
  detailLandRings: [],
  detailCountryFeatures: [],
  detailGeometryRequested: false,
  detailGeometryReady: false,
  focusedCountry: null,
  focusPoint: null,
  focusedRegion: null,
  visibleResults: initialResultCount(),
  globeVisible: true,
  ambientZoom: 1,
  savedIds: new Set(),
  savedStorageUnavailable: false,
  savedOnly: Boolean(initialFinderHistory?.savedOnly),
  inspectorOpen: Boolean(initialResource || initialFinderHistory?.selectedId),
  clusterIds: []
};
state.savedIds = loadSavedResources();

const activeGlobePointers = new Map();

const root = document.getElementById("root");
let pinSignature = "";
let pinElements = new Map();
let lastFrame = performance.now();
let globeRenderer = null;
let globeScene = null;
let globeCamera = null;
let globeWorld = null;
let globeSurface = null;
const globeLandMask = { value: null };
let globeCountryHighlight = null;
let globeUnitSphere = null;
let globeBaseCameraDistance = 3.2;
let earthTextureImage = null;
let earthTextureRequested = false;
let landGeometryPromise = null;
let landGeometryReady = false;
let earthDetailTextureImage = null;
let earthDetailTextureRequested = false;
let earthDetailTextureReady = false;
let pendingDetailGeometry = null;
let pendingDetailImage = null;
let liveSourceController = null;
let locationRequestGeneration = 0;
let globeCanvasElement = null;
let globeStageElement = null;
let globePinLayerElement = null;
let globeReadoutElement = null;
let globeViewportWidth = 1;
let globeViewportHeight = 1;
let globeLastPinUpdate = 0;
let slowMotionFrames = 0;
let motionResolution = null;
let lastPinClusters = [];
let globeLastReadoutUpdate = 0;
let globeCloseViewActive = false;
let globeServicePoints = null;
let globePointResources = null;
let globeContextLost = false;
let globeContextRecoveryExtension = null;
let globeFrameHandle = null;
let globeResizeObserver = null;
let globeRaycaster = null;
let globePointerNdc = null;
let globeProjectionVector = null;
let globeInverseWorldMatrix = null;
const globeResourceVectorCache = new WeakMap();

const icon = {
  globe: `<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`,
  search: `<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>`,
  external: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M20 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4"/></svg>`,
  check: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 4 4 10-10"/></svg>`,
  pin: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 21s7-5.3 7-11a7 7 0 1 0-14 0c0 5.7 7 11 7 11Z"/><circle cx="12" cy="10" r="2.4"/></svg>`,
  route: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 19c4-9 10 0 14-14"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/></svg>`,
  locate: `<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>`,
  copy: `<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>`,
  arrow: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14M14 7l5 5-5 5"/></svg>`,
  info: `<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>`,
  shield: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3 5 6v5c0 4.8 2.8 8.2 7 10 4.2-1.8 7-5.2 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></svg>`,
  pause: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>`,
  play: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m8 5 11 7-11 7z"/></svg>`,
  reset: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
  plus: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>`,
  minus: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>`,
  phone: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3.1 5.2 2 2 0 0 1 5.1 3h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.9a2 2 0 0 1-.5 2.1L9 11a16 16 0 0 0 4 4l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.9.6 2.9.7a2 2 0 0 1 1.7 2Z"/></svg>`,
  bookmark: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 4h12v17l-6-4-6 4z"/></svg>`,
  share: `<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5"/></svg>`,
  print: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2"/><path d="M7 14h10v7H7z"/></svg>`,
  download: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M4 20h16"/></svg>`,
  filter: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>`,
  menu: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
  close: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg>`
};

const regionViews = {
  world: { label: "World view", lon: -90, lat: 26, zoom: 1 },
  americas: { label: "Americas", lon: -88, lat: 16, zoom: 1.02 },
  europeAfrica: { label: "Europe & Africa", lon: 13, lat: 18, zoom: 1.02 },
  asia: { label: "Asia", lon: 92, lat: 24, zoom: 1.02 },
  oceania: { label: "Oceania", lon: 145, lat: -23, zoom: 1.04 }
};

const countryNameAliases = {
  "South Sudan": "S. Sudan",
  "Türkiye": "Turkey",
  "United States": "United States of America"
};


function allTypes(resource) {
  return [resource.category, ...(resource.secondaryCategories || [])];
}

function availableResources() {
  return [...resources, ...state.liveResources];
}

function isLikelyUnitedStatesPoint(location) {
  if (!location) return false;
  const { lat, lng } = location;
  return (lat >= 24 && lat <= 50 && lng >= -125 && lng <= -66)
    || (lat >= 51 && lat <= 72 && lng >= -180 && lng <= -129)
    || (lat >= 18 && lat <= 23 && lng >= -161 && lng <= -154);
}

function categoryCount(type) {
  return resources.filter((resource) => allTypes(resource).includes(type)).length;
}

const reviewFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC"
});
function checkedDate(value) {
  return reviewFormatter.format(new Date(`${value}T00:00:00Z`));
}

function latestReviewDate() {
  return [...resources].map((resource) => resource.lastChecked).sort().at(-1);
}

function directCount() {
  return resources.filter((resource) => resource.kind === "direct").length;
}

function selectedResource() {
  return state.filtered.find((resource) => resource.id === state.selectedId) || null;
}

function reviewLabel(resource) {
  return resource.verificationMethod === "live-official-feed" ? `Live ${checkedDate(resource.lastChecked)}` : checkedDate(resource.lastChecked);
}

function distanceLabel(resource) {
  if (!state.userLocation) return "";
  const distance = resourceDistanceKm(state.userLocation, resource);
  if (distance === null) return resource.coverageNote || "Area-wide resource finder — not a service location";
  return distance < 10 ? `${distance.toFixed(1)} km away` : `${Math.round(distance).toLocaleString()} km away`;
}

function locationResultLabel(resource) {
  if (resource.serviceAccess) return "Choose service access";
  if (isContactOnly(resource)) return `${contactOnlyLabel} · check coverage`;
  if (resource.locationPrecision === "address") return resource.accessType;
  if (!state.userLocation) return resource.accessType;
  if (resource.kind === "direct") return isMappableSite(resource)
    ? [resource.accessType, distanceLabel(resource)].filter(Boolean).join(" · ")
    : resource.accessType;
  if (["global", "worldwide"].includes(String(resource.country).toLowerCase())) return "Worldwide resource finder";
  if (state.userCountry && resource.country === state.userCountry) return `${state.userCountry} resource finder`;
  return "Resource finder for this area";
}

function googleMapsUrl(resource, directions = false) {
  const coordinate = resource.locationPrecision === "address" ? resource.address : `${resource.lat},${resource.lng}`;
  return directions
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(coordinate)}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coordinate)}`;
}

function appleMapsUrl(resource, directions = false) {
  const coordinate = resource.locationPrecision === "address" ? resource.address : `${resource.lat},${resource.lng}`;
  const params = directions
    ? `daddr=${encodeURIComponent(coordinate)}&dirflg=d`
    : resource.locationPrecision === "address" ? `q=${encodeURIComponent(coordinate)}` : `q=${encodeURIComponent(resource.name)}&ll=${encodeURIComponent(coordinate)}`;
  return `https://maps.apple.com/?${params}`;
}

function directionsUrl(resource) {
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    ? appleMapsUrl(resource, true)
    : googleMapsUrl(resource, true);
}

function shell() {
  root.innerHTML = `
    <a class="skip-link" href="#finder">Skip to find help</a>

    <main>
      <section class="finder" id="finder">
        <div class="finder__grid">
          <aside class="finder-sidebar">
            <div class="finder-intro">
              <h1>Find help</h1>
              <p>Search for food, shelter, health care, showers, clothing, drinking water, and other essentials. Every listing links to the organization offering the service.</p>
            </div>

            <div class="finder-search" role="search">
              <label class="finder-search-label" for="resourceSearch">What do you need?</label>
              <div class="search-box">
                ${icon.search}
                <input id="resourceSearch" type="search" maxlength="180" placeholder="Search by service or place" autocomplete="off">
                <button id="clearSearch" type="button" aria-label="Clear search" title="Clear search" hidden>${icon.close}</button>
              </div>
              <div class="finder-place"><label for="resourcePlace" data-i18n="place">Place (city, region, country or postal code)</label><input id="resourcePlace" type="search" placeholder="City, region or postal code" enterkeyhint="search" maxlength="180" autocomplete="off" value="${escapeHtml(state.place)}"></div>
              <p class="sr-only" id="searchStatus" aria-live="polite"></p>
              <p class="search-geography-hint" id="searchGeographyHint" role="status" hidden></p>
            </div>
            <a class="jump-results" id="jumpResults" href="#results"><span>View results</span><small id="matchingResultCount">${resources.length.toLocaleString()} listed</small></a>

            <div class="location-actions">
              <button class="location-button" id="locateMe" type="button">${icon.locate}<span>Use my location</span></button>
              <button class="location-clear" id="clearLocation" type="button" hidden>Clear</button>
            </div>
            <p class="location-status" id="locationStatus" aria-live="polite">Nearby service locations appear first. Regional resource finders appear after them.</p>
            <p class="location-recovery" id="locationRecovery" role="status" aria-live="polite" hidden></p>
            <p class="live-source-status" id="liveSourceStatus" role="status" aria-live="polite" aria-atomic="true">In the United States, location search also includes current USDA summer meal sites.</p>
            <p class="location-privacy">Your browser uses location to sort nearby listings. For U.S. meal searches, the USDA receives only an approximate area. You can search by place instead. <a href="/privacy#location">How location works</a></p>
            <p class="finder-safety"><strong>Immediate danger?</strong> Contact local emergency services. RWN does not provide emergency response. <a href="/terms#urgent-help">Safety notice</a></p>

            <details class="filter-disclosure">
              <summary>${icon.filter}<strong>Filters</strong><span id="filterSummary">All 7 types of help</span></summary>
              <div class="finder-controls">
                <div class="filter-heading"><span>Types of help</span><button type="button" id="toggleAll">Clear</button></div>
                <div role="group" class="layer-list" id="layerList" aria-label="Aid category filters"></div>

                <div class="filter-heading"><span>Listing type</span></div>
                <div role="group" class="access-switch" aria-label="Resource type filter">
                  <button class="is-active" type="button" data-access="all" aria-pressed="true">All</button>
                  <button type="button" data-access="direct" aria-pressed="false">Service sites</button>
                  <button type="button" data-access="discovery" aria-pressed="false">Resource finders</button>
                </div>
              </div>
            </details>

          </aside>

          <section id="service-map" tabindex="-1" class="globe-stage" aria-label="Interactive globe of free essential services">
            <div class="globe-meta">
              <div><span class="status-dot"></span><strong>Service map</strong></div>
              <div class="globe-meta__tools">
                <span id="globeCount"></span>
                <span class="globe-detail-status" id="globeDetailStatus">Standard boundaries</span>
                <button class="globe-inspector-toggle" id="openInspector" type="button" hidden>Service details</button>
                <button type="button" class="map-satellite" data-satellite="" aria-haspopup="dialog">
                  <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5"/></svg>
                  <span>Satellite</span>
                </button>
                <label class="region-menu">
                  <span class="sr-only">Focus globe region</span>
                  <select id="regionFocus" aria-label="Focus globe region">
                    <option value="focus" hidden>This area</option>
                    <option value="world" selected>World view</option>
                    <option value="americas">Americas</option>
                    <option value="europeAfrica">Europe &amp; Africa</option>
                    <option value="asia">Asia</option>
                    <option value="oceania">Oceania</option>
                  </select>
                </label>
              </div>
            </div>
            <canvas id="globeCanvas" class="globe-canvas" tabindex="0" role="img" aria-describedby="globeHelp" aria-label="Interactive globe showing free essential services and resource finders"></canvas>
            <p class="sr-only" id="globeHelp">Drag left or right to rotate. On touch screens, vertical swipes keep scrolling the page and two fingers zoom the globe. Use plus and minus, or hold Control or Command while scrolling, for precise zoom. Select a service point for details. Higher-detail boundaries and imagery load as you move closer.</p>
            <div class="globe-pin-layer" id="pinLayer"></div>
            <div class="globe-cluster-tray" id="globeClusterTray" hidden></div>
            <div class="globe-empty" id="globeEmpty" hidden></div>
            <div class="globe-fallback" id="globeFallback" hidden>
              <p id="globeFallbackMessage"><strong>The interactive map needs WebGL,</strong> which this browser or device has turned off.</p>
              <p>Every listing is still available as text, with the same contact details, sources and review dates.</p>
              <div class="globe-fallback__actions"><a class="globe-fallback__action" href="/directory">Open the text directory</a><button class="globe-fallback__retry" id="retryGlobe" type="button" hidden>Try the interactive map again</button></div>
            </div>
            <div role="group" class="globe-controls" aria-label="Globe controls">
              <button class="globe-compass" id="northGlobe" type="button" title="Orient north" aria-label="Orient globe north"><span>N</span><i></i></button>
              <button type="button" id="zoomIn" title="Zoom in" aria-label="Zoom in">${icon.plus}</button>
              <button type="button" id="zoomOut" title="Zoom out" aria-label="Zoom out">${icon.minus}</button>
              <button type="button" id="resetGlobe" title="Reset globe view" aria-label="Reset globe view">${icon.reset}</button>
              <button type="button" id="toggleMotion" title="Resume globe rotation" aria-label="Resume globe rotation">${icon.play}</button>
            </div>
            <div class="globe-readout" id="globeReadout" aria-live="polite"></div>
            <div class="globe-legend" id="globeLegend"></div>
            <p class="globe-gesture-hint" aria-hidden="true">Drag to rotate · Double-click, pinch or + / − to zoom</p>
          </section>

          <aside class="resource-panel" id="resourcePanel" aria-live="polite"></aside>
        </div>

        <div class="directory-strip">
          <p id="catalogReach"><strong>${resources.length}</strong> listings checked against original sources <span>${directCount()} service locations</span> <span id="liveSourceReach">USDA meal-site counts checked with a U.S. location search</span> <a href="/directory">Use the text directory</a></p>
          <p role="note">${icon.info}<span>If someone is in immediate danger, contact local emergency services. RWN does not provide emergency response.</span></p>
        </div>

        <div class="results-section" id="results">
          <div class="results-heading">
            <div><span class="section-kicker">Search results</span><h2 id="resultTitle">Find a service</h2><p id="resultCount" aria-live="polite"></p></div>
            <div class="results-tools">
              <button class="directory-tool" type="button" id="toggleSaved" aria-pressed="false">${icon.bookmark}<span>Saved</span><b id="savedCount">0</b></button>
              <button class="directory-tool" type="button" id="retrySavedServices" aria-describedby="savedStorageStatus" hidden>Retry saved services</button>
              <button class="directory-tool" type="button" id="downloadDirectory">${icon.download}<span>Download CSV</span></button>
            </div>
          </div>
          <p id="savedStorageStatus" role="status" hidden></p>
          <div class="resource-list-head" aria-hidden="true"><span>Service</span><span>Location</span><span>Help offered</span><span>Access</span><span>Checked</span><span></span></div>
          <div class="resource-grid resource-list" id="resourceGrid"></div>
          <div class="results-actions"><button class="outline-button outline-button--dark" type="button" id="showMoreResults" hidden>Show more resources</button></div>
        </div>
      </section>

      <section class="about-rwn" id="about">
        <div class="about-rwn__heading">
          <span class="section-kicker">How it works</span>
          <h2>One place to find the basics.</h2>
          <p>Real World Needs brings together public information about free essential services. Find a service, check the details, and contact the organization directly.</p>
        </div>
        <div class="mission-steps">
          <article><span>01</span><h3>Find</h3><p>Search by place or need. You can also use your location to see nearby services first.</p></article>
          <article><span>02</span><h3>Check</h3><p>Review the hours, cost, eligibility, contact details, and the date we last checked the source.</p></article>
          <article><span>03</span><h3>Contact</h3><p>Call the organization, visit its website, or open directions in Apple Maps or Google Maps.</p></article>
        </div>
      </section>

      <section class="source-band" id="standards">
        <div class="source-band__heading">
          <span class="section-kicker">How we check listings</span>
          <h2>Information you can check for yourself.</h2>
          <p>Each listing links to its original source and shows when we last checked it. We include cost and eligibility details whenever they apply.</p>
        </div>
        <div class="principle-grid" id="principleGrid"></div>
      </section>

      <section class="accountability" id="accountability">
        <div class="accountability__heading">
          <span class="section-kicker">About the directory</span>
          <h2>Made to help you take the next step.</h2>
          <p>RWN helps people find essential services and contact the organizations that provide them. We do not decide eligibility, reserve services, or accept donations or personal requests through this website.</p>
        </div>
        <div class="accountability-status">
          <article class="is-live"><span>${icon.search}</span><div><small>Find</small><h3>Search by need or place</h3><p>Browse service locations, regional resource finders, and recognized support networks.</p></div></article>
          <article><span>${icon.shield}</span><div><small>Check</small><h3>See the original source</h3><p>Every listing names its source, shows when it was checked, and links to the organization’s current information.</p></div></article>
          <article><span>${icon.info}</span><div><small>Contact</small><h3>Confirm before you go</h3><p>Hours, availability, and eligibility can change. Contact the organization before making a long trip.</p></div></article>
        </div>
      </section>
    </main>

    ${siteFooter({ clearBrowserData: true })}

    <div class="status-toast" id="statusToast" role="status" aria-live="polite"></div>
  `;
  // Put the skip link before the server-rendered header in keyboard order.
  document.body.prepend(root.querySelector(".skip-link"));
}

function notify(message) {
  const toast = document.getElementById("statusToast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(notify.timeoutId);
  notify.timeoutId = window.setTimeout(() => toast.classList.remove("is-visible"), 3200);
}

function finderHistorySnapshot() {
  return {
    query: state.query,
    place: state.place,
    postalArea: finderIntentControls?.snapshot() || null,
    accessMode: state.accessMode,
    activeTypes: [...state.activeTypes],
    savedOnly: state.savedOnly,
    selectedId: state.selectedId || null,
    inspectorOpen: Boolean(state.inspectorOpen && state.selectedId)
  };
}

function writeFinderHistory(mode = "replace") {
  const snapshot = finderHistorySnapshot();
  const signature = JSON.stringify(snapshot);
  if (mode === "push" && signature === writeFinderHistory.lastSignature) return;
  const url = state.selectedId
    ? privateResourceUrl(window.location.href, state.selectedId)
    : clearResourceFromUrl(window.location.href);
  window.history[mode === "push" ? "pushState" : "replaceState"]({ ...(window.history.state || {}), [FINDER_HISTORY_KEY]: snapshot }, "", url);
  writeFinderHistory.lastSignature = signature;
}

function restoreFinderHistory(historyState) {
  const snapshot = historyState?.[FINDER_HISTORY_KEY];
  // Native in-page links create history entries without our finder snapshot.
  // Keep the current search and attach it to the new entry so Back/Forward
  // can restore it, while leaving the section fragment and scroll untouched.
  if (!snapshot) {
    window.history.replaceState({ ...(historyState || {}), [FINDER_HISTORY_KEY]: finderHistorySnapshot() }, "", window.location.href);
    return;
  }
  state.query = sanitizeFinderQuery(snapshot?.query);
  state.place = sanitizeFinderQuery(snapshot?.place);
  finderIntentControls?.restore(snapshot?.postalArea);
  const placeInput = document.getElementById("resourcePlace");
  if (placeInput) placeInput.value = state.place;
  state.accessMode = finderAccessFromHistory(snapshot?.accessMode);
  state.activeTypes = finderTypesFromHistory(snapshot?.activeTypes);
  state.savedOnly = Boolean(snapshot?.savedOnly);
  state.selectedId = resources.some((resource) => resource.id === snapshot?.selectedId) ? snapshot.selectedId : null;
  state.inspectorOpen = Boolean(snapshot?.inspectorOpen && state.selectedId);
  const input = document.getElementById("resourceSearch");
  if (input) input.value = state.query;
  updateFilters();
  writeFinderHistory.lastSignature = JSON.stringify(finderHistorySnapshot());
}

function renderStatic() {
  document.getElementById("layerList").innerHTML = resourceTypes.map((type) => {
    const category = categories[type];
    return `
      <button class="layer-toggle is-active" type="button" data-type="${type}" style="--layer:${category.color};--glow:${category.glow}" aria-pressed="true">
        <span class="layer-toggle__swatch"></span><span>${category.label}</span><strong>${categoryCount(type)}</strong><span class="layer-toggle__check">${icon.check}</span>
      </button>
    `;
  }).join("");

  document.getElementById("principleGrid").innerHTML = trustPrinciples.map((principle, index) => `
    <article><span>0${index + 1}</span><div><h3>${principle.title}</h3><p>${principle.text}</p></div></article>
  `).join("");

}

function kindLabel(resource) {
  if (isContactOnly(resource)) return contactOnlyLabel;
  if (resource.serviceAccess) return "Service access routes";
  if (resource.kind === "direct") return "Service location";
  if (resource.kind === "locator") return "Resource finder";
  return "Service network";
}

// Only the latest draft may publish a ranking. Keep one in-memory result set
// so changing category, access, or saved filters never repeats text scoring.
async function prepareFinderRanking(query, place, current) {
  const intent = resolveSearchIntent(query, place, finderIntentControls?.snapshot());
  if (!intent.query && !intent.area && !intent.place) {
    state.ranking = null;
    return;
  }
  if (state.ranking?.matches(intent, state.liveResources)) return;
  const live = state.liveResources;
  const rows = await rankFinderRecords(live.length ? availableResources() : resources, intent, current);
  if (!rows || !current()) return;
  state.ranking = {
    rows,
    matches: (next, catalog) => catalog === live && intent.query === next.query &&
      intent.place === next.place && intent.area?.postal === next.area?.postal &&
      intent.area?.radius === next.area?.radius
  };
}

function updateFilters() {
  wakeGlobe();
  const intent = resolveSearchIntent(state.query, state.place, finderIntentControls?.snapshot());
  const searchQuery = intent.query;
  finderIntentControls?.render();
  const ranked = state.ranking?.matches(intent, state.liveResources) ? state.ranking.rows : null;
  const base = state.viewMode === "aid"
    ? (ranked ?? availableResources()).filter(resource => ranked
      ? matchesResource(resource, "", state.activeTypes)
      : resourceMatchesIntent(resource, intent) && matchesResource(resource, searchQuery, state.activeTypes))
    : [];
  let accessFiltered = base.filter((resource) => {
    if (state.accessMode === "direct") return resource.kind === "direct";
    if (state.accessMode === "discovery") return resource.kind !== "direct";
    return true;
  });
  if (state.savedOnly) accessFiltered = accessFiltered.filter((resource) => state.savedIds.has(resource.id));

  state.filtered = state.userLocation
    ? rankResourcesForLocation(accessFiltered, state.userLocation, state.userCountry, searchQuery)
    : searchQuery && !ranked
      ? [...accessFiltered].sort((a, b) => resourceSearchScore(b, searchQuery) - resourceSearchScore(a, searchQuery) || a.name.localeCompare(b.name))
      : accessFiltered;
  state.mapSites = state.filtered.filter(isMappableSite);
  const geographyHint = document.getElementById("searchGeographyHint");
  if (geographyHint) {
    const choices = searchGeographyChoices(state.filtered, searchQuery);
    geographyHint.hidden = choices.length < 2;
    geographyHint.textContent = choices.length < 2 ? "" : choices.some(choice => choice.countryMatch)
      ? `This place name may mean ${choices.map(choice => choice.countryMatch ? `the country ${choice.country}` : `${choice.city}, ${choice.country}`).join(" or ")}. Add a country or region to narrow the results.`
      : `${choices[0].city} has listings in ${choices.map(choice => choice.country).join(" and ")}. Add a country or region to narrow the results.`;
  }
  state.visibleResults = initialResultCount();
  state.clusterIds = [];

  if (state.selectedId && !state.filtered.some((resource) => resource.id === state.selectedId)) {
    state.selectedId = null;
    state.inspectorOpen = false;
  }

  if (!state.selectedId && !state.dragging && !state.pinching) orientToMatches();
  syncGlobePointLayer();
  renderControls();
  renderResourcePanel();
  renderResults();
  renderClusterTray();
  pinSignature = "";
  document.dispatchEvent(new CustomEvent("rwn:filters-updated"));
}

function nearbyExactCount(maximumKm = 250) {
  if (!state.userLocation) return 0;
  return state.mapSites.filter((resource) => {
    const distance = resourceDistanceKm(state.userLocation, resource);
    return distance !== null && distance <= maximumKm;
  }).length;
}

function renderLocationState() {
  const button = document.getElementById("locateMe");
  const clear = document.getElementById("clearLocation");
  const status = document.getElementById("locationStatus");
  const recovery = document.getElementById("locationRecovery");
  if (!button || !clear || !status) return;
  const active = Boolean(state.userLocation);
  button.classList.toggle("has-location", active);
  button.innerHTML = active ? `${icon.locate}<span>Recenter near me</span>` : `${icon.locate}<span>Use my location</span>`;
  button.setAttribute("aria-label", active ? "Recenter the globe near my location" : "Use my location to show nearby service locations first");
  clear.hidden = !active;
  if (!active) {
    status.textContent = "Nearby service locations appear first. Regional resource finders appear after them.";
    if (recovery) {
      recovery.hidden = !state.locationRecovery;
      recovery.replaceChildren();
      if (state.locationRecovery) {
        recovery.append(document.createTextNode(state.locationRecovery));
        if (state.locationRetryAvailable) {
          const retry = document.createElement("button");
          retry.id = "retryLocation";
          retry.type = "button";
          retry.textContent = "Try again";
          recovery.append(" ", retry);
        }
      }
    }
    return;
  }
  state.locationRecovery = "";
  state.locationRetryAvailable = false;
  if (recovery) {
    recovery.hidden = true;
    recovery.textContent = "";
  }
  const accuracy = state.userLocationAccuracy ? `Location accuracy about ${Math.round(state.userLocationAccuracy).toLocaleString()} m.` : "";
  const country = state.userCountry ? ` Resource finders for ${state.userCountry} appear after nearby locations.` : "";
  status.textContent = `${nearbyExactCount()} service ${nearbyExactCount() === 1 ? "location" : "locations"} listed within 250 km. ${accuracy}${country}`.trim();
}

function renderLiveSourceState() {
  const status = document.getElementById("liveSourceStatus");
  const reach = document.getElementById("liveSourceReach");
  const inUnitedStates = state.userLocation && state.userCountry === "United States";
  const settled = state.liveSourceStatus === "loaded" || state.liveSourceStatus === "unavailable";
  const hasNationalCount = inUnitedStates && settled && Number.isSafeInteger(state.liveNationalCount) && state.liveNationalCount >= 0;
  const national = hasNationalCount ? ` · USDA lists ${state.liveNationalCount.toLocaleString()} meal ${state.liveNationalCount === 1 ? "site" : "sites"} as active nationally today` : " · National count unavailable";
  let message;
  if (state.liveSourceStatus === "loading") {
    message = "Checking USDA for current summer meal sites in an approximate 160 km search area…";
  } else if (state.liveSourceStatus === "loaded") {
    const visible = state.liveResources.length;
    const available = state.liveNearbyAvailable;
    message = visible === 0
      ? `No current USDA meal sites were returned for this search area${national}. Other services and resource finders remain available.`
      : available > visible
        ? `Loaded the closest ${visible.toLocaleString()} of ${available.toLocaleString()} current USDA meal sites nearby${national}.`
        : `Loaded ${visible.toLocaleString()} current USDA meal ${visible === 1 ? "site" : "sites"} nearby${national}.`;
  } else if (state.liveSourceStatus === "unavailable") {
    message = `${state.liveSourceError || "Nearby USDA meal-site information is temporarily unavailable. The rest of the directory is still available."} ${national.slice(3)}.`;
  } else if (state.userLocation && state.userCountry !== "United States") {
    message = "USDA meal-site information covers the United States. Other services and resource finders remain available.";
  } else {
    message = "In the United States, location search also includes current USDA summer meal sites, dates, and meal times.";
  }
  // Avoid repeating the live announcement during unrelated filter updates.
  if (status && status.textContent !== message) status.textContent = message;
  const reachMessage = hasNationalCount
    ? `${state.liveNationalCount.toLocaleString()} USDA meal ${state.liveNationalCount === 1 ? "site" : "sites"} listed as active nationally today`
    : inUnitedStates && state.liveSourceStatus === "loading"
      ? "Checking current USDA meal-site counts…"
      : inUnitedStates && settled
        ? "Current national USDA meal-site count unavailable"
        : "USDA meal-site counts checked with a U.S. location search";
  // Update only the source count, preserving catalog totals and the directory link.
  if (reach && reach.textContent !== reachMessage) reach.textContent = reachMessage;
}

function renderControls() {
  const aidMode = state.viewMode === "aid";
  document.querySelectorAll("[data-view-mode]").forEach((button) => {
    const active = button.dataset.viewMode === state.viewMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("[data-access]").forEach((button) => {
    const active = button.dataset.access === state.accessMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    button.disabled = !aidMode;
  });
  document.querySelectorAll("[data-type]").forEach((button) => {
    const active = state.activeTypes.has(button.dataset.type);
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    button.disabled = !aidMode;
  });
  const search = document.getElementById("resourceSearch");
  search.disabled = !aidMode;
  if (document.activeElement !== search && !hasPendingSearch() && search.value !== state.query) search.value = state.query;
  document.getElementById("clearSearch").hidden = !search.value;
  document.getElementById("locateMe").disabled = !aidMode;
  renderLocationState();
  document.getElementById("toggleAll").disabled = !aidMode;
  document.getElementById("toggleAll").textContent = state.activeTypes.size === resourceTypes.length ? "Clear" : "Show all";
  const typeCount = state.activeTypes.size;
  document.getElementById("filterSummary").textContent = typeCount === resourceTypes.length
    ? `All ${resourceTypes.length} types of help`
    : `${typeCount} of ${resourceTypes.length} types of help`;
  const mappedCount = state.mapSites.length;
  document.getElementById("globeCount").textContent = aidMode && state.savedOnly && state.savedStorageUnavailable ? "Saved unavailable" : aidMode ? (mappedCount === state.filtered.length ? `${mappedCount} listings` : `${mappedCount} mapped · ${state.filtered.length - mappedCount} list only`) : "0 listings";
  document.getElementById("searchStatus").textContent = aidMode && state.savedOnly && state.savedStorageUnavailable ? "Saved list unavailable" : aidMode ? `${state.filtered.length} matching services` : "No public requests are listed";
  const savedToggle = document.getElementById("toggleSaved");
  savedToggle.classList.toggle("is-active", state.savedOnly);
  savedToggle.setAttribute("aria-pressed", String(state.savedOnly));
  document.getElementById("savedCount").textContent = state.savedStorageUnavailable ? "Unavailable" : String(state.savedIds.size);
  const savedResultCount = document.getElementById("matchingResultCount");
  if (savedResultCount && state.savedOnly && state.savedStorageUnavailable) savedResultCount.textContent = "Saved unavailable";
  const savedStatus = document.getElementById("savedStorageStatus");
  const savedRetry = document.getElementById("retrySavedServices");
  if (savedStatus) {
    savedStatus.hidden = !state.savedStorageUnavailable;
    savedStatus.textContent = state.savedStorageUnavailable
      ? "Your saved list could not be read. Check this browser’s storage settings, then retry. Previously loaded saved listings may be out of date."
      : "";
  }
  if (savedRetry) {
    const focusedRetry = document.activeElement === savedRetry;
    savedRetry.hidden = !state.savedStorageUnavailable;
    if (focusedRetry && savedRetry.hidden) savedToggle.focus({ preventScroll: true });
  }
  renderLiveSourceState();

  document.getElementById("globeLegend").innerHTML = aidMode
    ? resourceTypes.filter((type) => state.activeTypes.has(type)).map((type) => `<span style="--legend:${categories[type].color}"><i></i>${categories[type].label}</span>`).join("")
    : `<span><i></i>Public requests</span>`;

  const empty = document.getElementById("globeEmpty");
  empty.hidden = state.mapSites.length > 0;
  empty.innerHTML = state.viewMode === "needs"
    ? `<strong>No public requests are listed</strong><p>RWN does not guess where help is needed or publish requests that have not been reviewed.</p>`
    : state.filtered.length
      ? `<strong>No confirmed map pins</strong><p>Matching listings have no map location. Read their coverage and contact details in the results below.</p>`
    : state.savedOnly && state.savedStorageUnavailable
      ? `<strong>Saved services are unavailable</strong><p>Check this browser’s storage settings, then use Retry saved services below. You can turn off Saved to browse all services.</p>`
    : state.savedOnly
      ? `<strong>No saved services match</strong><p>Turn off Saved or adjust the current filters.</p>`
      : `<strong>No matching services</strong><p>Adjust the search, layers, or resource type.</p>`;
}

function serviceLayerTags(resource) {
  return allTypes(resource).map((type) => `<span style="--tag:${categories[type].color}" title="${categories[type].label}"><i></i><b>${categories[type].label}</b></span>`).join("");
}

function renderResourcePanel() {
  const panel = document.getElementById("resourcePanel");
  const grid = document.querySelector(".finder__grid");
  const inspectorToggle = document.getElementById("openInspector");
  const focused = document.activeElement;
  const focusInPanel = panel.contains(focused);
  const resource = selectedResource();
  const inspectorVisible = Boolean(resource && state.inspectorOpen);
  panel.hidden = !inspectorVisible;
  grid?.classList.toggle("is-panel-collapsed", !inspectorVisible);
  if (inspectorToggle) inspectorToggle.hidden = !resource || inspectorVisible;
  if (!resource) {
    panel.innerHTML = "";
    if (focusInPanel || focused === inspectorToggle) document.getElementById("resourceSearch")?.focus();
    return;
  }
  if (!inspectorVisible) {
    panel.innerHTML = "";
    if (focusInPanel) {
      // The text-first map fallback hides the globe chrome and its opener.
      const target = inspectorToggle?.getClientRects().length ? inspectorToggle : document.getElementById("resourceSearch");
      target?.focus();
    }
    return;
  }

  const category = categories[resource.category];
  const saved = state.savedIds.has(resource.id);
  const exact = isMappableSite(resource);
  const addressOnly = resource.locationPrecision === "address";
  const physical = exact || addressOnly || resource.kind === "direct";
  const resourceIndex = state.filtered.findIndex((item) => item.id === resource.id);
  const previous = resourceIndex > 0 ? state.filtered[resourceIndex - 1] : null;
  const next = resourceIndex >= 0 ? state.filtered[resourceIndex + 1] : null;
  const live = resource.verificationMethod === "live-official-feed";
  const freeModel = freeAccessModels[resource.costModel];
  const contactOnly = isContactOnly(resource);
  const actionUrl = safeExternalUrl(resource.accessUrl || resource.providerUrl || resource.sourceUrl);
  const sourceUrl = safeExternalUrl(resource.sourceUrl);
  const accessActions = resource.serviceAccess ? serviceActions(resource, { mapProvider: /iPad|iPhone|iPod/.test(navigator.userAgent) ? "apple" : "google" }) : null;
  const sourceAction = contactOnly ? "Open contact website" : resource.providerUrl ? "Visit organization website" : physical ? "Visit service website" : "Find a local service";
  panel.style.setProperty("--accent", category.color);
  panel.innerHTML = `
    <div class="panel-source"><span class="panel-source__verification">${icon.check} ${live ? "Current agency data" : "Source checked"}<b>· ${freeAccessLabel(resource, true)}</b></span><span class="panel-source__actions"><a href="#standards">Review process ${icon.arrow}</a><button id="closeInspector" type="button" title="Close service details" aria-label="Close service details">${icon.close}</button></span></div>
    <div role="group" class="panel-navigation" aria-label="Move through matching resources"><button id="previousResource" type="button" ${previous ? "" : "disabled"} aria-label="Previous matching resource">${icon.arrow}</button><span>${resourceIndex + 1} of ${state.filtered.length}</span><button id="nextResource" type="button" ${next ? "" : "disabled"} aria-label="Next matching resource">${icon.arrow}</button></div>
    <div class="panel-title"><span class="panel-pin">${icon.pin}</span><div><h2 id="resourcePanelHeading" tabindex="-1">${escapeHtml(resource.name)}</h2><p>${escapeHtml(formatResourcePlace(resource))}</p></div></div>
    ${exact ? `<button class="map-open-site" type="button" data-satellite="${escapeHtml(resource.id)}" aria-haspopup="dialog">${icon.pin}<span>View on satellite map</span>${icon.arrow}</button>` : ""}
    ${sourceClosureMarkup(resource)}
    <p class="panel-precision ${physical ? "is-exact" : "is-coverage"}">${Object.hasOwn(resource, "serviceAccess") ? `${icon.info}<span>${escapeHtml(serviceAccessNotice(resource))}</span>` : contactOnly ? `${icon.info}<span>${contactOnlyNotice(resource)}</span>` : addressOnly ? `${icon.check}<span><strong>Service location</strong>. Directions use the reviewed street address. No map pin or distance is shown.</span>` : exact ? `${icon.check}<span><strong>Service location</strong> — the pin uses the published coordinates.</span>` : physical ? `${icon.info}<span>Confirm the service address with the provider before visiting.</span>` : `${icon.info}<span><strong>Resource finder</strong> — check coverage with the provider.</span>`}</p>
    <p class="panel-summary">${escapeHtml(resource.summary)}</p>
    <div class="service-tags">${serviceLayerTags(resource)}</div>
    <details class="panel-detail-disclosure" ${window.innerWidth > 1220 ? "open" : ""}>
      <summary><strong>Service details</strong><span>Cost, contact, and eligibility</span><i>${icon.plus}</i></summary>
      <div class="panel-detail-content">
        <dl class="panel-facts">
          <div><dt>Access</dt><dd>${escapeHtml(resource.accessType)}</dd></div>
          <div><dt>Cost</dt><dd><strong class="free-cost">${freeAccessLabel(resource)}</strong><span class="cost-note">${escapeHtml(resource.costNote)}</span>${freeModel ? `<small class="cost-scope">${freeModel.description}</small>` : ""}</dd></div>
          <div><dt>${resource.serviceAccess ? "Reference address" : physical ? "Address" : "Coverage"}</dt><dd>${escapeHtml(resource.address)}</dd></div>
          ${resource.serviceAccess ? `<div><dt>Service access</dt><dd>${escapeHtml(serviceAccessSummary(resource))}</dd></div>` : ""}
          ${resource.hours ? `<div><dt>Hours</dt><dd>${escapeHtml(resource.hours)}</dd></div>` : ""}
          ${resource.phone ? `<div><dt>Phone</dt><dd>${phoneMarkup(resource.phone)}</dd></div>` : ""}
          ${contactOnly && resource.phoneAccess ? `<div><dt>Dialing scope</dt><dd>${escapeHtml(resource.phoneAccess)}</dd></div>` : ""}
          ${resource.eligibility ? `<div><dt>Eligibility</dt><dd>${escapeHtml(resource.eligibility)}</dd></div>` : ""}
          ${resource.validFrom && resource.validThrough ? `<div><dt>Active dates</dt><dd>${checkedDate(resource.validFrom)}–${checkedDate(resource.validThrough)}</dd></div>` : ""}
          ${state.userLocation && exact && !resource.serviceAccess ? `<div><dt>Distance</dt><dd>${escapeHtml(distanceLabel(resource))}</dd></div>` : ""}
          ${!exact && resource.coverageNote ? `<div><dt>${contactOnly ? "Coverage limits" : "Map note"}</dt><dd>${escapeHtml(resource.coverageNote)}</dd></div>` : ""}
        </dl>
        <div class="panel-services"><h3>Services offered</h3><ul>${resource.services.map((service) => `<li>${icon.check}<span>${escapeHtml(service)}</span></li>`).join("")}</ul></div>
      </div>
    </details>
    <div class="availability-note"><span>${icon.info}</span><p><strong>${contactOnly ? "Check before contacting" : "Confirm before you go"}</strong>${escapeHtml(availabilityInstructions(resource))}</p></div>
    <details class="panel-source-note"><summary>Where this information came from</summary><p><strong>${escapeHtml(resource.sourceName)}</strong> · ${escapeHtml(resource.sourceKind)} · ${kindLabel(resource)}</p><p>${escapeHtml(resource.sourceDetail)}</p>${!contactOnly && resource.coordinateNote ? `<p>${escapeHtml(resource.coordinateNote)}</p>` : ""}${resource.providerUrl && sourceUrl ? `<p><a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">View the original public data ${icon.external}</a></p>` : ""}<p>${live ? "Updated" : "Last checked"} <time datetime="${escapeHtml(resource.lastChecked)}">${checkedDate(resource.lastChecked)}</time></p></details>
    <div class="panel-actions panel-actions--primary">
      ${Object.hasOwn(resource, "serviceAccess") ? (accessActions || []).map(action => `<a class="primary-button" href="${escapeHtml(action.href)}" target="_blank" rel="noopener noreferrer">${icon.route}<span>${escapeHtml(action.label)}</span></a>`).join("") : exact || addressOnly ? `<a class="primary-button" href="${escapeHtml(directionsUrl(resource))}" target="_blank" rel="noopener noreferrer">${icon.route}<span>Directions</span></a>` : ""}
      ${actionUrl ? `<a class="secondary-button" href="${escapeHtml(actionUrl)}" target="_blank" rel="noopener noreferrer">${sourceAction} ${icon.external}</a>` : '<span class="secondary-button">Official website unavailable</span>'}
    </div>
    ${exact && !Object.hasOwn(resource, "serviceAccess") ? `<div class="panel-map-actions"><a href="${escapeHtml(appleMapsUrl(resource))}" target="_blank" rel="noopener noreferrer">Apple Maps</a><a href="${escapeHtml(googleMapsUrl(resource))}" target="_blank" rel="noopener noreferrer">Google Maps</a></div>` : ""}
    <div class="panel-utilities">
      ${live ? "" : `<button type="button" id="saveResource" ${state.savedStorageUnavailable ? 'disabled aria-label="Saving unavailable" aria-describedby="savedStorageStatus"' : `aria-label="${saved ? "Remove saved service" : "Save service"}" aria-pressed="${saved}"`}>${icon.bookmark}<span>${state.savedStorageUnavailable ? "Save unavailable" : saved ? "Saved" : "Save"}</span></button>`}
      <button type="button" id="shareResource" aria-label="Share service">${icon.share}<span>Share</span></button>
      <button type="button" id="copyAddress" aria-label="${resource.serviceAccess ? "Copy service access" : physical ? "Copy address" : "Copy coverage"}">${icon.copy}<span>${resource.serviceAccess ? "Copy service access" : physical ? "Copy address" : "Copy coverage"}</span></button>
    </div>
  `;

  document.getElementById("copyAddress")?.addEventListener("click", async () => {
    try {
      await copyText(resource.serviceAccess ? serviceAccessSummary(resource) : resource.address);
      notify(resource.serviceAccess ? "Service access copied" : physical ? "Address copied" : "Coverage copied");
    } catch {
      notify(`${physical ? "The address" : "The coverage"} could not be copied. Select and copy it from Service details.`);
    }
  });
  document.getElementById("saveResource")?.addEventListener("click", () => toggleSavedResource(resource.id));
  document.getElementById("shareResource")?.addEventListener("click", () => shareResource(resource));
  document.getElementById("previousResource")?.addEventListener("click", () => previous && setSelected(previous.id));
  document.getElementById("nextResource")?.addEventListener("click", () => next && setSelected(next.id));
  document.getElementById("closeInspector")?.addEventListener("click", () => {
    state.inspectorOpen = false;
    renderResourcePanel();
  });
  // Replacing the inspector removes its focused controls. Keep the matching
  // action usable, or orient the visitor at the new service at a list boundary.
  if (focusInPanel || focused === inspectorToggle) {
    const replacement = focused?.id ? document.getElementById(focused.id) : null;
    const target = replacement && panel.contains(replacement) && !replacement.disabled
      ? replacement : document.getElementById("resourcePanelHeading");
    target?.focus({ preventScroll: true });
  }
}

function resourceCard(resource) {
  const category = categories[resource.category];
  const selected = resource.id === state.selectedId;
  const aidLabels = allTypes(resource).map((type) => categories[type].label).join(" · ");
  const listingType = resource.serviceAccess ? "Service access routes" : isContactOnly(resource) ? contactOnlyLabel : resource.locationPrecision === "address" || isExactServiceSite(resource) ? "Service location" : "Resource finder";
  const sourcePrefix = resource.sourceName === resource.name ? "" : `<span data-provider-text lang="en">${escapeHtml(resource.sourceName)}</span> · `;
  const costLabel = freeAccessLabel(resource, true);
  const costSuffix = costLabel === listingType ? "" : ` · <b>${costLabel}</b>`;
  const openAccess = resource.openAccess === true ? `<em class="resource-row__open-access">Open access</em>` : "";
  return `
    <article class="resource-card resource-row ${selected ? "is-selected" : ""}" style="--accent:${category.color}">
      <button type="button" data-resource-id="${escapeHtml(resource.id)}">
        <span class="resource-row__service"><i></i><span><strong data-provider-text lang="en">${escapeHtml(resource.name)}</strong><small>${sourcePrefix}<span data-interface-text>${listingType}</span>${costSuffix}${openAccess}</small></span></span>
        <span class="resource-row__place" data-provider-text lang="en">${escapeHtml(formatResourcePlace(resource))}</span>
        <span class="resource-row__aid">${aidLabels}</span>
        <span class="resource-row__access" lang="en" data-provider-text>${escapeHtml(locationResultLabel(resource))}</span>
        <time class="resource-row__reviewed" datetime="${escapeHtml(resource.lastChecked)}">${reviewLabel(resource)}</time>
        <span class="resource-row__arrow">${icon.arrow}</span>
      </button>
      ${sourceClosureMarkup(resource)}
    </article>
  `;
}

function emptyResultsCopy({ viewMode, savedOnly, savedCount, savedStorageUnavailable }) {
  if (viewMode === "needs") return { title: "No public requests are listed.", detail: "RWN does not accept or publish personal requests through this website.", action: "" };
  if (savedOnly && savedStorageUnavailable) return { title: "Saved services are unavailable.", detail: "This browser’s saved list could not be read. Check its storage settings and use Retry saved services, or turn off Saved to browse all services.", action: "" };
  if (savedOnly && !savedCount) return { title: "No saved services yet.", detail: "Open a service listing and choose Save to keep it in this browser.", action: "Browse all services" };
  if (savedOnly) return { title: "No saved services match these filters.", detail: "Change your search or browse all services. Your saved list stays on this browser.", action: "Browse all services" };
  return { title: "No services match these filters.", detail: "Try another place, service, or listing type. RWN may not have every service.", action: "Clear search and filters" };
}

function renderResults() {
  const count = document.getElementById("resultCount");
  const grid = document.getElementById("resourceGrid");
  const showMore = document.getElementById("showMoreResults");
  const matchingResultCount = document.getElementById("matchingResultCount");
  const visibleResources = state.filtered.slice(0, state.visibleResults);
  document.getElementById("resultTitle").textContent = state.viewMode === "needs" ? "Public requests" : state.savedOnly ? "Saved services" : state.userLocation ? "Help near you" : "Find a service";
  count.textContent = state.viewMode === "aid"
    ? `${state.userLocation ? `${nearbyExactCount()} service locations within 250 km · ` : ""}Showing ${visibleResources.length} of ${state.filtered.length} listings`
    : "No public requests are listed";
  const empty = emptyResultsCopy({ viewMode: state.viewMode, savedOnly: state.savedOnly, savedCount: state.savedIds.size, savedStorageUnavailable: state.savedStorageUnavailable });
  if (state.savedOnly && state.savedStorageUnavailable) count.textContent = state.filtered.length ? "Showing previously loaded saved listings. Your current saved list is unavailable." : "Your saved list is unavailable.";
  const previous = state.renderedRows;
  // Keep already-enhanced links and open access disclosures intact on Show more.
  // Live service updates replace record objects and must invalidate these rows.
  if (previous?.length && state.renderedSelection === state.selectedId &&
      previous.every((resource, index) => visibleResources[index] === resource)) {
    if (visibleResources.length > previous.length) {
      grid.insertAdjacentHTML("beforeend", visibleResources.slice(previous.length).map(resourceCard).join(""));
    }
  } else {
    grid.innerHTML = state.filtered.length
      ? visibleResources.map(resourceCard).join("")
      : `<div class="results-empty"><strong>${empty.title}</strong><p>${empty.detail}</p>${empty.action ? `<button class="results-empty__reset" id="clearFinderFilters" type="button">${empty.action}</button>` : ""}</div>`;
  }
  state.renderedRows = visibleResources;
  state.renderedSelection = state.selectedId;
  if (matchingResultCount) matchingResultCount.textContent = state.savedOnly && state.savedStorageUnavailable ? "Saved unavailable" : `${state.filtered.length.toLocaleString()} ${state.filtered.length === 1 ? "match" : "matches"}`;
  showMore.hidden = state.visibleResults >= state.filtered.length;
  refreshSearchPreparation();
}

function setSelected(id, focus = true, reveal = "panel", historyMode = "push") {
  state.selectedId = id;
  state.inspectorOpen = true;
  state.clusterIds = [];
  const resource = selectedResource();
  if (resource && !isMappableSite(resource) && reveal === "map") reveal = "panel";
  if (focus && resource) focusGlobeOn(resource, reveal === "map");
  renderResourcePanel();
  renderResults();
  renderClusterTray();
  pinSignature = "";
  writeFinderHistory(historyMode);
  if (reveal) {
    const target = reveal === "map" ? document.querySelector(".globe-stage") : document.getElementById("resourcePanel");
    const bounds = target?.getBoundingClientRect();
    const headerOffset = document.querySelector(".rwn-site-header")?.getBoundingClientRect().height || 0;
    if (target && bounds && (bounds.top < headerOffset || bounds.bottom > window.innerHeight)) {
      if (reveal === "map") {
        state.globeVisible = true;
        wakeGlobe();
      }
      target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    }
  }
}

function toggleSavedResource(id) {
  try {
    const saved = readSavedResources().has(id);
    const ids = setResourceSaved(id, !saved);
    state.savedIds = new Set([...ids].filter((savedId) => resources.some((resource) => resource.id === savedId)));
    state.savedStorageUnavailable = false;
  } catch {
    refreshSavedResources({ preserveView: true });
    notify("Your saved list could not be changed. Check this browser’s storage settings and try again.");
    return;
  }
  if (state.savedOnly) updateFilters();
  else {
    renderControls();
    renderResourcePanel();
    renderResults();
  }
  notify(state.savedIds.has(id) ? "Service saved only in this browser" : "Service removed from saved");
}

function refreshSavedResources({ preserveView = false } = {}) {
  const previousIds = state.savedIds;
  state.savedIds = loadSavedResources();
  const unchanged = previousIds.size === state.savedIds.size && [...previousIds].every(id => state.savedIds.has(id));
  if (state.savedOnly && !state.savedStorageUnavailable && !(preserveView && unchanged)) updateFilters();
  else {
    renderControls();
    renderResourcePanel();
    // A failed read leaves the last loaded rows and current selection intact.
    // Only replace empty guidance, where unavailable must not look like empty.
    if (state.savedOnly && !state.filtered.length) renderResults();
    else if (state.savedOnly && state.savedStorageUnavailable) document.getElementById("resultCount").textContent = "Showing previously loaded saved listings. Your current saved list is unavailable.";
  }
}

async function copyText(value) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
  const focused = document.activeElement;
  const input = document.createElement("textarea");
  input.value = value;
  input.setAttribute("readonly", "");
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.append(input);
  try {
    input.select();
    if (!document.execCommand("copy")) throw new Error("Copy unavailable");
  } finally {
    const restoreFocus = document.activeElement === input;
    input.remove();
    if (restoreFocus && focused?.isConnected) focused.focus({ preventScroll: true });
  }
}

async function shareResource(resource) {
  const url = resource.verificationMethod === "live-official-feed" ? new URL(googleMapsUrl(resource)) : privateResourceUrl(window.location.href, resource.id);
  const data = { title: resource.name, text: `${resource.name} · ${formatResourcePlace(resource)}`, url: url.toString() };
  if (navigator.share) {
    try {
      await navigator.share(data);
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  try {
    await copyText(data.url);
    notify("Service link copied");
  } catch {
    notify("The service link could not be copied. Please try again.");
  }
}

function downloadDirectory() {
  const fields = ["Name", "City", "Country", "Type", "Aid", "Access", "Cost", "Address or coverage", "Reviewed", "Official source", "Service access"];
  const includeContact = state.filtered.some(isContactOnly);
  if (includeContact) fields.push("Location precision", "Coverage details", "Eligibility", "Phone", "Phone dialing scope", "Online access");
  const rows = state.filtered.map((resource) => [
    resource.name,
    resource.city,
    resource.country,
    kindLabel(resource),
    allTypes(resource).map((type) => categories[type].label).join("; "),
    resource.accessType,
    resource.costNote,
    resource.address,
    resource.lastChecked,
    resource.sourceUrl,
    serviceAccessSummary(resource),
    ...(includeContact ? [resource.locationPrecision, resource.coverageNote, resource.eligibility, resource.phone, resource.phoneAccess, resource.accessUrl] : [])
  ]);
  const csv = [fields, ...rows].map((row) => row.map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "rwn-service-directory.csv";
  anchor.click();
  URL.revokeObjectURL(url);
  notify(`Downloaded ${state.filtered.length} listings`);
}

// Reframe geographically specific searches. Do not pull a global search, or
// one spanning multiple continents, toward an arbitrary first match.
function localExtent(sites) {
  if (!sites.length) return null;
  let west = 180, east = -180, north = -90, south = 90;
  for (const site of sites) {
    west = Math.min(west, site.lng);
    east = Math.max(east, site.lng);
    south = Math.min(south, site.lat);
    north = Math.max(north, site.lat);
    if (east - west > 65 || north - south > 50) return null;
  }
  const span = Math.max(east - west, north - south);
  return {
    center: { lat: (north + south) / 2, lng: (east + west) / 2 },
    zoom: Math.max(3, Math.min(16, Math.floor(Math.log2(350 / Math.max(.002, span)))))
  };
}

let searchOriented = false;
function orientToMatches() {
  const extent = (state.place || state.query || state.savedOnly) && localExtent(state.mapSites);
  if (!extent) {
    if (searchOriented) focusRegion("world");
    searchOriented = false;
    return;
  }
  searchOriented = true;
  state.targetLat = extent.center.lat;
  state.targetLon = extent.center.lng;
  state.targetZoom = Math.min(5, Math.max(1.5, extent.zoom / 2));
  state.velocityLon = state.velocityLat = 0;
  state.focusedRegion = state.focusPoint = null;
  setCountryHighlight(null);
  document.getElementById("regionFocus").value = "focus";
  state.interactionUntil = performance.now() + 7000;
}

let satelliteLoading = false;
async function openSatellite(id) {
  if (satelliteLoading || document.querySelector("dialog.satellite[open]")) return;
  const group = id === "group";
  const sites = group ? clusterMembers(state.clusterIds) : state.mapSites;
  const requested = id && !group ? sites.find(site => site.id === id)
    : !group && state.focusPoint && sites.find(site => site.id === state.selectedId);
  const selected = requested || (sites.length === 1 ? sites[0] : null);
  const extent = !selected && (group || searchOriented) && localExtent(sites);
  const center = selected ? { lat: selected.lat, lng: selected.lng } : extent?.center || {
    lat: state.targetLat ?? state.rotationLat, lng: state.targetLon ?? state.rotationLon
  };
  const zoom = selected ? 18 : extent?.zoom || Math.min(9, 3 + Math.floor(Math.log2(state.targetZoom)));
  satelliteLoading = true;
  try {
    const { showSatellite } = await import("./satellite-view.js");
    await showSatellite({
      center, selected, sites, zoom,
      countryAt: point => resourceCountryForFeature(countryAtCoordinate(point.lat, point.lng)?.properties.NAME),
      onSelect: site => {
        setSelected(site.id);
        document.getElementById("resourcePanelHeading")?.focus({ preventScroll: true });
      }
    });
  } catch {
    notify("Satellite imagery is unavailable. The service directory is still available.");
  } finally {
    satelliteLoading = false;
  }
}


function focusGlobeOn(resource, immediate = false) {
  wakeGlobe();
  if (!hasMapCoordinates(resource) || !isMappableSite(resource)) {
    state.focusPoint = null;
    state.targetLat = null;
    state.targetLon = null;
    setCountryHighlight(null);
    return;
  }
  state.targetLon = resource.lng;
  state.targetLat = clampGlobeLatitude(resource.lat);
  state.targetZoom = window.innerWidth <= 600 ? 3.8 : 4.8;
  if (immediate) {
    state.rotationLon = state.targetLon;
    state.rotationLat = state.targetLat;
    state.zoom = state.targetZoom;
    state.targetLon = null;
    state.targetLat = null;
  }
  state.velocityLon = 0;
  state.velocityLat = 0;
  state.focusPoint = { lat: resource.lat, lng: resource.lng };
  state.focusedRegion = null;
  setCountryHighlight(resource.country);
  const regionSelect = document.getElementById("regionFocus");
  if (regionSelect) regionSelect.value = "focus";
  state.interactionUntil = performance.now() + 7000;
}

function focusGlobeNearUser() {
  if (!state.userLocation) return;
  state.targetLon = state.userLocation.lng;
  state.targetLat = Math.max(-70, Math.min(70, state.userLocation.lat));
  state.targetZoom = Math.min(maxGlobeZoom(), window.innerWidth <= 600 ? 3.4 : 4.2);
  state.velocityLon = 0;
  state.velocityLat = 0;
  state.focusPoint = { ...state.userLocation };
  state.focusedRegion = null;
  setCountryHighlight(state.userCountry);
  const regionSelect = document.getElementById("regionFocus");
  if (regionSelect) regionSelect.value = "focus";
  state.interactionUntil = performance.now() + 7000;
}

function clearUserLocation() {
  locationRequestGeneration += 1;
  liveSourceController?.abort();
  liveSourceController = null;
  state.userLocation = null;
  state.userLocationAccuracy = null;
  state.userCountry = null;
  state.liveResources = [];
  state.liveNearbyAvailable = 0;
  state.liveNationalCount = null;
  state.liveSourceStatus = "idle";
  state.liveSourceError = "";
  state.locationRecovery = "";
  state.locationRetryAvailable = false;
  document.getElementById("locateMe")?.classList.remove("has-location", "is-loading");
  updateFilters();
}

function clearFinderFilters({ focus = true, historyMode = "push" } = {}) {
  cancelPendingSearch();
  clearUserLocation();
  state.query = "";
  state.place = "";
  finderIntentControls?.restore(null);
  const placeInput = document.getElementById("resourcePlace");
  if (placeInput) placeInput.value = "";
  state.accessMode = "all";
  state.activeTypes = createInitialTypeSet();
  state.savedOnly = false;
  state.selectedId = null;
  state.inspectorOpen = false;
  const input = document.getElementById("resourceSearch");
  if (input) input.value = "";
  updateFilters();
  writeFinderHistory(historyMode);
  if (focus) input?.focus();
}

async function loadLiveResourcesNearUser() {
  if (!state.userLocation || state.userCountry !== "United States") return;
  liveSourceController?.abort();
  const controller = new AbortController();
  liveSourceController = controller;
  state.liveSourceStatus = "loading";
  state.liveSourceError = "";
  state.liveNationalCount = null;
  renderLiveSourceState();
  const options = { signal: controller.signal };
  const [nearbyResult, countResult] = await Promise.allSettled([
    fetchNearbyUsdaSites(state.userLocation, options),
    fetchUsdaActiveCount(options)
  ]);
  if (controller.signal.aborted || liveSourceController !== controller) return;

  state.liveNationalCount = countResult.status === "fulfilled" ? countResult.value : null;
  if (nearbyResult.status === "rejected") {
    state.liveResources = [];
    state.liveNearbyAvailable = 0;
    state.liveSourceStatus = "unavailable";
    state.liveSourceError = "Nearby USDA meal-site information could not be loaded. The rest of the directory is still available.";
    updateFilters();
    return;
  }

  const ranked = nearbyResult.value
    .map((resource) => ({ resource, distance: resourceDistanceKm(state.userLocation, resource) }))
    .filter(({ distance }) => distance !== null && distance <= 250)
    .sort((a, b) => a.distance - b.distance || a.resource.name.localeCompare(b.resource.name));
  state.liveNearbyAvailable = ranked.length;
  state.liveResources = ranked.slice(0, 300).map(({ resource }) => resource);
  state.liveSourceStatus = "loaded";
  updateFilters();
}

function latLngVector(lat, lng, radius = 1) {
  const latitude = toRad(lat);
  const longitude = toRad(lng);
  const cosLat = Math.cos(latitude);
  return new THREE.Vector3(
    radius * cosLat * Math.sin(longitude),
    radius * Math.sin(latitude),
    radius * cosLat * Math.cos(longitude)
  );
}

function cachedResourceVector(resource) {
  let vector = globeResourceVectorCache.get(resource);
  if (vector) return vector;
  vector = latLngVector(resource.lat, resource.lng, 1.0008);
  globeResourceVectorCache.set(resource, vector);
  return vector;
}

function projectResourceGlobePoint(resource, width, height) {
  if (!globeWorld || !globeCamera || !hasMapCoordinates(resource)) return OFFSCREEN_POINT;
  globeProjectionVector.copy(cachedResourceVector(resource)).applyMatrix4(globeWorld.matrixWorld);
  const scale = globeWorld.scale.x || 1;
  const depth = globeProjectionVector.z / scale;
  globeProjectionVector.project(globeCamera);
  return {
    x: (globeProjectionVector.x * 0.5 + 0.5) * width,
    y: (-globeProjectionVector.y * 0.5 + 0.5) * height,
    z: depth
  };
}

// Filters may change many times between visible frames. Keep the newest
// immutable result set and upload it only when the map is actually drawn.
function syncGlobePointLayer(drawing = false) {
  if (!drawing) {
    wakeGlobe();
    return;
  }
  if (globePointResources === state.mapSites) return;
  if (!globeServicePoints) {
    globeServicePoints = createGlobePointLayer(state.mapSites, categories, {
      pixelRatio: globeRenderer.getPixelRatio()
    });
    globeWorld.add(globeServicePoints);
    globeStageElement?.classList.add("has-gpu-points");
  } else {
    replaceGlobePointResources(globeServicePoints, state.mapSites, categories);
  }
  globePointResources = state.mapSites;
  pinSignature = "";
}

function createGlobeTexture() {
  const image = earthDetailTextureImage || earthTextureImage;
  // Avoid allocating a temporary 2K bitmap while the real surface downloads.
  const texture = image ? new THREE.Texture(image)
    : new THREE.DataTexture(new Uint8Array([7, 43, 69, 255]), 1, 1);
  texture.wrapS = THREE.RepeatWrapping;
  // The close-up texture is magnified. Avoid a second mip chain and an
  // expensive mipmap generation stall when promoting it from the base map.
  if (earthDetailTextureImage) {
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
  }
  texture.needsUpdate = true;
  return texture;
}

function loadEarthImagery() {
  if (earthTextureImage || earthTextureRequested) return;
  earthTextureRequested = true;
  const image = new Image();
  image.decoding = "async";
  image.onload = () => {
    earthTextureImage = image;
    refreshGlobeSurface();
  };
  image.onerror = () => {
    earthTextureRequested = false;
    console.warn("Earth imagery could not be loaded; aid locations remain available.");
  };
  image.src = "/media/earth-blue-marble.jpg";
}

function loadDetailEarthImagery() {
  if (earthDetailTextureRequested || navigator.connection?.saveData || document.visibilityState === "hidden") return;
  const connectionType = String(navigator.connection?.effectiveType || "").toLowerCase();
  if (connectionType === "slow-2g" || connectionType === "2g") return;
  if ((globeRenderer?.capabilities.maxTextureSize || 0) < 4096) return;
  earthDetailTextureRequested = true;
  const status = document.getElementById("globeDetailStatus");
  if (status && state.detailGeometryReady) status.textContent = "detailed · loading HD surface…";
  const image = new Image();
  image.decoding = "async";
  image.onload = () => {
    pendingDetailImage = image;
    wakeGlobe();
  };
  image.onerror = () => {
    if (status && state.detailGeometryReady) status.textContent = "detailed boundaries";
  };
  // Limit the 128 MiB decode to deep zoom on fast, high-density displays.
  const largeSurface = state.zoom >= 6 && window.innerWidth > 900
    && globeViewportWidth * window.devicePixelRatio >= 1200
    && globeRenderer.capabilities.maxTextureSize >= 8192
    && !window.matchMedia("(pointer: coarse)").matches;
  image.src = largeSurface ? "/media/earth-blue-marble-detail.jpg" : "/media/earth-blue-marble-mobile.jpg";
}

// Rasterize each boundary once when geography loads. The shader samples both
// land (red) and borders (green) without resubmitting thousands of line segments.
function updateGlobeLandMask() {
  const features = state.detailGeometryReady ? state.detailCountryFeatures : state.countryFeatures;
  if (!features.length) return;
  const canvas = document.createElement("canvas");
  const width = Math.min(globeRenderer.capabilities.maxTextureSize,
    state.detailGeometryReady && window.innerWidth > 600 ? 4096 : 2048);
  canvas.width = width;
  canvas.height = width / 2;
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#f00";
  ctx.strokeStyle = "#0f0";
  ctx.lineWidth = state.detailGeometryReady ? .85 : 1.1;
  for (const feature of features) {
    const polygons = feature.geometry?.type === "Polygon" ? [feature.geometry.coordinates]
      : feature.geometry?.type === "MultiPolygon" ? feature.geometry.coordinates : [];
    for (const polygon of polygons) {
      const path = new Path2D();
      let min = 0, max = width;
      for (const ring of polygon) {
        let previousX = null;
        for (const [lng, lat] of ring) {
          let x = (lng + 180) / 360 * width;
          const y = (90 - lat) / 180 * canvas.height;
          if (previousX === null) path.moveTo(x, y);
          else {
            x -= Math.round((x - previousX) / width) * width;
            path.lineTo(x, y);
          }
          min = Math.min(min, x);
          max = Math.max(max, x);
          previousX = x;
        }
        path.closePath();
      }
      // Only polygons crossing the date line need an extra wrapped copy.
      for (let offset = max > width ? -width : 0; offset <= (min < 0 ? width : 0); offset += width) {
        ctx.setTransform(1, 0, 0, 1, offset, 0);
        ctx.fill(path, "evenodd");
        ctx.stroke(path);
      }
    }
  }
  globeLandMask.value?.dispose();
  globeLandMask.value = new THREE.CanvasTexture(canvas);
  globeLandMask.value.wrapS = THREE.RepeatWrapping;
  globeSurface.material.uniforms.hasGeography.value = true;
}

function featureNameForCountry(name) {
  return countryNameAliases[name] || name;
}

function resourceCountryForFeature(name) {
  return Object.entries(countryNameAliases).find(([, featureName]) => featureName === name)?.[0] || name;
}

function countryFeatureByName(name) {
  const featureName = featureNameForCountry(name);
  const features = state.detailGeometryReady ? state.detailCountryFeatures : state.countryFeatures;
  return features.find((feature) => feature.properties?.NAME === featureName) || null;
}

function setCountryHighlight(name) {
  state.focusedCountry = name || null;
  if (!globeWorld) return;
  if (globeCountryHighlight) {
    globeCountryHighlight.geometry.dispose();
    globeCountryHighlight.material.dispose();
    globeWorld.remove(globeCountryHighlight);
    globeCountryHighlight = null;
  }

  const feature = name ? countryFeatureByName(name) : null;
  if (!feature) return;
  const positions = [];
  for (const ring of extractRings(feature.geometry)) {
    for (let index = 1; index < ring.length; index += 1) {
      const start = latLngVector(ring[index - 1][1], ring[index - 1][0], 1.012);
      const end = latLngVector(ring[index][1], ring[index][0], 1.012);
      positions.push(...start.toArray(), ...end.toArray());
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  globeCountryHighlight = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color: 0xa8ffd2,
    transparent: true,
    opacity: 0.95,
    depthWrite: false
  }));
  globeCountryHighlight.renderOrder = 4;
  globeWorld.add(globeCountryHighlight);
}

function refreshGlobeSurface() {
  if (!globeSurface) return;
  const earth = globeSurface.material.uniforms.earth;
  earth.value.dispose();
  earth.value = createGlobeTexture();
  wakeGlobe();
}

function initThreeGlobe() {
  const canvas = document.getElementById("globeCanvas");
  globeCanvasElement = canvas;
  globeStageElement = canvas?.closest(".globe-stage") || null;
  globePinLayerElement = document.getElementById("pinLayer");
  globeReadoutElement = document.getElementById("globeReadout");
  if (canvas && !canvas.dataset.rwnContextRecovery) {
    canvas.dataset.rwnContextRecovery = "true";
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      globeContextLost = true;
      state.autoRotate = false;
      pauseGlobe();
      reportGlobeUnavailable("The interactive map paused because this device lost its graphics context. You can keep using text results or try the map again.", true);
    });
    canvas.addEventListener("webglcontextrestored", () => {
      recoverGlobeContext();
    });
  }
  const updateGlobeViewport = () => {
    const rect = canvas?.getBoundingClientRect();
    if (!rect) return;
    globeViewportWidth = Math.max(1, rect.width);
    globeViewportHeight = Math.max(1, rect.height);
  };
  updateGlobeViewport();
  if ("ResizeObserver" in window && canvas && !globeResizeObserver) {
    globeResizeObserver = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      globeViewportWidth = Math.max(1, box.width);
      globeViewportHeight = Math.max(1, box.height);
      state.targetZoom = Math.min(maxGlobeZoom(), state.targetZoom);
      wakeGlobe();
    });
    globeResizeObserver.observe(canvas);
  }
  try {
    globeRenderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: "high-performance" });
  } catch (error) {
    console.error("WebGL globe could not be initialized.", error);
    globeRenderer = null;
    reportGlobeUnavailable();
    return false;
  }
  globeContextRecoveryExtension = globeRenderer.getContext().getExtension("WEBGL_lose_context");
  globeRenderer.outputColorSpace = THREE.SRGBColorSpace;
  globeRenderer.setClearColor(0x02131f, 0);

  globeScene = new THREE.Scene();
  globeCamera = new THREE.PerspectiveCamera(42, 1, 0.02, 100);
  globeCamera.position.set(0, 0, 3.2);

  globeWorld = new THREE.Group();
  globeWorld.rotation.order = "XYZ";
  globeScene.add(globeWorld);
  globeUnitSphere = new THREE.Sphere(new THREE.Vector3(), 1);
  globeSurface = createGlobeSurface(THREE, createGlobeTexture(), globeLandMask);
  globeWorld.add(globeSurface);
  updateGlobeLandMask();
  return true;
}

// The interactive globe requires WebGL. When it is unavailable the map is
// replaced with a direct route into the text directory rather than a
// lower-fidelity drawing, so every visitor still reaches the listings.
let globeUnavailableReported = false;
function reportGlobeUnavailable(message = "Interactive map unavailable on this device", retry = false) {
  if (globeUnavailableReported && !retry) return;
  globeUnavailableReported = true;
  const stage = globeStageElement || document.querySelector(".globe-stage");
  if (stage) stage.classList.add("is-globe-unavailable");
  const status = document.getElementById("globeReadout");
  if (status) status.textContent = message;
  const fallback = document.getElementById("globeFallback");
  if (fallback) fallback.hidden = false;
  const fallbackMessage = document.getElementById("globeFallbackMessage");
  if (fallbackMessage) fallbackMessage.textContent = message;
  const retryButton = document.getElementById("retryGlobe");
  if (retryButton) retryButton.hidden = !retry;
}

function resetGlobeContextResources() {
  pauseGlobe();
  // Renderer disposal alone does not release the geometries and textures that
  // the old scene owned. Deduplicate shared map/emissive textures.
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  globeScene?.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of [object.material].flat().filter(Boolean)) {
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      for (const uniform of Object.values(material.uniforms || {})) {
        if (uniform.value?.isTexture) textures.add(uniform.value);
      }
    }
  });
  if (globeLandMask.value) textures.add(globeLandMask.value);

  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of textures) texture.dispose();
  globeLandMask.value = null;
  globeRenderer?.dispose();
  globeRenderer = null;
  globeScene = null;
  globeCamera = null;
  globeWorld = null;
  globeSurface = null;
  globeCountryHighlight = null;
  globeUnitSphere = null;
  globeServicePoints = null;
  globePointResources = null;
  pinSignature = "";
  lastPinClusters = [];
}

function recoverGlobeContext() {
  if (!globeCanvasElement) return;
  resetGlobeContextResources();
  globeContextLost = false;
  globeUnavailableReported = false;
  globeStageElement?.classList.remove("is-globe-unavailable");
  const fallback = document.getElementById("globeFallback");
  if (fallback) fallback.hidden = true;
  const retryButton = document.getElementById("retryGlobe");
  if (retryButton) retryButton.hidden = true;
  try {
    if (!initThreeGlobe() || globeRenderer.getContext().isContextLost()) {
      globeContextLost = true;
      reportGlobeUnavailable("The interactive map is still unavailable. You can keep using the text directory.", true);
      return;
    }
    loadEarthImagery();
    loadLandGeometry();
    syncGlobePointLayer();
    wakeGlobe();
    notify("Interactive map restored");
  } catch {
    globeContextLost = true;
    reportGlobeUnavailable("The interactive map is still unavailable. You can keep using the text directory.", true);
  }
}

function renderThreeGlobe(width, height, now) {
  if (!globeRenderer) return false;
  const canvas = globeRenderer.domElement;
  const dprCap = width < 480 ? 2 : 1.6;
  const nativeRatio = Math.min(window.devicePixelRatio || 1, dprCap);
  // Do not resize the drawing buffer for every zoom step. Only switch to a
  // lighter buffer for sustained slow motion, and restore detail at rest.
  const moving = globeHasMotion(state);
  if (!moving) {
    motionResolution = null;
    slowMotionFrames = 0;
  } else if (!motionResolution) {
    slowMotionFrames = state.frameInterval > 29 ? slowMotionFrames + 1 : 0;
    if (slowMotionFrames >= 3) {
      state.mapUnderLoad = true;
      motionResolution = Math.min(nativeRatio, Math.max(.64, nativeRatio * .64));
    } else if (state.frameInterval > 0 && state.frameInterval < 22) {
      state.mapUnderLoad = false;
    }
  }
  const dpr = motionResolution || nativeRatio;
  syncGlobePointLayer(true);
  updateGlobePointLayer(globeServicePoints, { zoom: state.zoom, pixelRatio: dpr, opacity: 0.96 });
  if (!frameBufferMatches(canvas, width, height, dpr)) {
    globeRenderer.setDrawingBufferSize(width, height, dpr);
    globeCamera.aspect = width / height;
    globeBaseCameraDistance = cameraDistanceForSphere(42, globeCamera.aspect, 1.012, 1.036);
    globeCamera.updateProjectionMatrix();
  }

  globeWorld.rotation.y = -toRad(state.rotationLon);
  globeWorld.rotation.x = toRad(state.rotationLat);
  globeWorld.updateMatrixWorld(true);
  const viewProfile = globeViewProfile(state.zoom * state.ambientZoom, { mobile: window.innerWidth <= 600 });
  if (Math.abs(globeCamera.fov - viewProfile.fov) > 0.02) {
    globeCamera.fov = viewProfile.fov;
    globeCamera.updateProjectionMatrix();
  }
  globeCamera.position.z = Math.max(viewProfile.minimumCameraDistance, globeBaseCameraDistance / viewProfile.opticalZoom);
  globeCamera.updateMatrixWorld(true);

  globeSurface.material.uniforms.zoom.value = state.zoom;
  renderPins(width, height, now);
  globeRenderer.render(globeScene, globeCamera);
  return true;
}

function clusterVisibleResources(width, height) {
  const selected = selectedResource();
  // Leave a full touch target between count labels, even on small screens.
  const threshold = Math.max(54, Math.min(width * .15, 96) / Math.sqrt(state.zoom));
  const entries = [];
  let selectedEntry = null;

  const mapped = globeServicePoints.userData.resources;
  for (let index = 0; index < mapped.length; index++) {
    const resource = mapped[index];
    const point = projectResourceGlobePoint(resource, width, height);
    if (!globePointVisible(point.z, globeCamera.position.z) || point.x <= 19 || point.x >= width - 19 || point.y <= 19 || point.y >= height - 19) continue;
    const entry = { resource, point, index };
    if (resource.id === selected?.id) selectedEntry = entry;
    else entries.push(entry);
  }
  if (selectedEntry) entries.unshift(selectedEntry);
  // The selected site anchors its group, even with multiple providers at one
  // address. Giving it a separate button would put two targets on one point.
  return clusterProjectedEntries(entries, threshold, null, !selectedEntry);
}

function renderPins(width, height, now = performance.now()) {
  const ambientMotion = state.autoRotate && now > state.interactionUntil && !state.dragging && !state.pinching;
  const moving = ambientMotion || state.dragging || state.pinching || Math.abs(state.velocityLon) > 0.18 || Math.abs(state.velocityLat) > 0.18 || Math.abs(state.targetZoom - state.zoom) > 0.008 || state.targetLon !== null;
  const gpuPointsActive = Boolean(globeServicePoints);
  globeStageElement?.classList.toggle("is-globe-moving", gpuPointsActive && moving);
  // Labels stay mounted and keep tracking their coordinates while the globe
  // moves. Only the label chrome fades (in CSS), so nothing pops in and out.
  // Clustering is the expensive half, so it is recomputed less often during
  // motion while positions still update every frame.
  const minInterval = ambientMotion ? 600 : 240;
  // Keep the same hit targets mounted until release. Replacing innerHTML
  // during a touch that started on a marker detaches its event target.
  const positionsOnly = state.touching || state.dragging || state.pinching
    || (pinSignature && globeHasMotion(state) && now - globeLastPinUpdate < minInterval);
  if (positionsOnly) {
    repositionPins(width, height);
    return;
  }
  globeLastPinUpdate = now;
  const layer = globePinLayerElement || document.getElementById("pinLayer");
  const selected = selectedResource();
  const clusters = clusterVisibleResources(width, height);
  globeServicePoints?.userData?.showGroups(clusters);
  const clusterKeys = clusters.map(cluster => cluster.members[0].id + ":" + cluster.members.length);
  const signature = `${state.viewMode}:${clusterKeys.join("|")}:${state.selectedId}`;
  if (pinSignature !== signature) {
    layer.innerHTML = clusters.map((cluster) => {
      const resource = cluster.members[0];
      const clustered = cluster.members.length > 1;
      const oneCategory = cluster.members.every((item) => item.category === resource.category);
      const color = oneCategory ? categories[resource.category].color : "#f5c45b";
      const glow = oneCategory ? categories[resource.category].glow : "rgba(245, 196, 91, 0.4)";
      const key = resource.id;
      const kinds = [...new Set(cluster.members.map(kindLabel))].join(" and ");
      if (clustered) {
        return `<button class="globe-pin globe-cluster${resource.id === selected?.id ? " is-selected" : ""}" type="button" data-globe-key="${escapeHtml(key)}" style="--pin:${color};--pin-glow:${glow}" aria-label="Explore ${cluster.members.length} grouped listings"><span aria-hidden="true"><b>${cluster.members.length.toLocaleString()}</b></span><strong>${cluster.members.length} listings in this area<small>${kinds}</small></strong></button>`;
      }
      const discoveryClass = resource.kind === "direct" ? "is-direct" : "is-discovery";
      return `<button class="globe-pin ${discoveryClass} ${resource.id === selected?.id ? "is-selected" : ""}" type="button" data-globe-key="${escapeHtml(key)}" data-pin-id="${escapeHtml(resource.id)}" style="--pin:${color};--pin-glow:${glow}" aria-label="Select ${escapeHtml(resource.name)}, ${kindLabel(resource)}" aria-current="${resource.id === selected?.id ? "true" : "false"}"><span></span><strong>${escapeHtml(resource.name)}<small>${escapeHtml(formatResourcePlace(resource))} · ${isExactServiceSite(resource) ? "Listed service location" : kindLabel(resource)}</small></strong></button>`;
    }).join("");
    pinElements = new Map([...layer.querySelectorAll("[data-globe-key]")].map((button) => [button.dataset.globeKey, button]));
    pinSignature = signature;
  }

  placePins(clusters, selected?.id || null);
  lastPinClusters = clusters;
}

function placePins(clusters, selectedId) {
  for (const cluster of clusters) {
    const key = cluster.members[0].id;
    const button = pinElements.get(key);
    if (!button) continue;
    const visible = globePointVisible(cluster.z, globeCamera.position.z);
    button.style.visibility = visible ? "visible" : "hidden";
    if (!visible) continue;
    button.style.transform = `translate3d(${cluster.x}px, ${cluster.y}px, 0) translate(-50%, -50%)`;
    button.style.zIndex = key === selectedId ? "1000" : String(Math.round(cluster.z * 100));
  }
}

// Project only the anchor of each visible group between full grouping passes.
function repositionPins(width, height) {
  if (!lastPinClusters.length || !pinElements.size) return;
  for (const cluster of lastPinClusters) {
    const point = projectResourceGlobePoint(cluster.members[0], width, height);
    cluster.x = point.x;
    cluster.y = point.y;
    cluster.z = point.z;
  }
  placePins(lastPinClusters, state.selectedId);
}

function formatCoordinate(value, positive, negative) {
  return `${Math.abs(value).toFixed(5)}°${value >= 0 ? positive : negative}`;
}

function updateGlobeReadout(now = performance.now()) {
  if (now - globeLastReadoutUpdate < 110) return;
  globeLastReadoutUpdate = now;
  const resource = selectedResource();
  const readout = globeReadoutElement || document.getElementById("globeReadout");
  if (!readout) return;
  const zoomLabel = `${state.zoom.toFixed(state.zoom < 2 ? 1 : 2)}×`;
  const detailLabel = earthDetailTextureReady
    ? "detailed + HD NASA"
    : state.detailGeometryReady ? "high-detail boundaries" : "standard boundaries";
  const mappedCount = globeServicePoints?.userData?.resources?.length ?? state.mapSites.length;
  const content = state.focusedRegion
    ? `<strong>${escapeHtml(state.focusedRegion)}</strong><span>${mappedCount} visible · ${zoomLabel} · ${detailLabel}</span>`
    : isMappableSite(resource) && state.focusPoint
    ? `<strong>${escapeHtml(resource.country === "Global" ? resource.region : resource.country)}</strong><span>${formatCoordinate(resource.lat, "N", "S")}, ${formatCoordinate(resource.lng, "E", "W")} · ${zoomLabel}</span>`
    : state.focusedCountry && state.focusPoint
      ? `<strong>${escapeHtml(state.focusedCountry)}</strong><span>${formatCoordinate(state.focusPoint.lat, "N", "S")}, ${formatCoordinate(state.focusPoint.lng, "E", "W")} · ${zoomLabel}</span>`
    : `<strong>World view</strong><span>${mappedCount} visible · ${zoomLabel} · ${detailLabel}</span>`;
  if (readout.innerHTML !== content) readout.innerHTML = content;
}

function shortestLongitude(from, to) {
  return normalizeLongitude(to - from);
}

function advanceGlobe(now) {
  const elapsed = Math.max(0, (now - lastFrame) / 1000);
  // Bound free-motion travel after a stalled frame, but let camera easing and
  // velocity decay follow elapsed time. Capping easing to 40ms made a slow
  // renderer replay seconds of camera motion long after the fingers released.
  const dt = Math.min(0.04, elapsed);
  lastFrame = now;
  state.frameInterval = elapsed * 1000;
  let isIdle = false;
  if (state.targetLon !== null) {
    const lonGap = shortestLongitude(state.rotationLon, state.targetLon);
    const latGap = state.targetLat - state.rotationLat;
    const focusEase = reduceMotion ? 1 : 1 - Math.exp(-elapsed * 6.2);
    state.rotationLon = normalizeLongitude(state.rotationLon + lonGap * focusEase);
    state.rotationLat += latGap * focusEase;
    if (Math.abs(lonGap) * (1 - focusEase) < 0.08 && Math.abs(latGap) * (1 - focusEase) < 0.08) {
      state.rotationLon = state.targetLon;
      state.rotationLat = state.targetLat;
      state.targetLon = null;
      state.targetLat = null;
    }
  } else if (!state.dragging && !state.pinching) {
    state.rotationLon = normalizeLongitude(state.rotationLon + state.velocityLon * dt);
    state.rotationLat = clampGlobeLatitude(state.rotationLat + state.velocityLat * dt);
    const friction = Math.exp(-5.6 * elapsed);
    state.velocityLon *= friction;
    state.velocityLat *= friction;
    isIdle = state.autoRotate && now > state.interactionUntil && Math.abs(state.velocityLon) < 0.12;
    if (isIdle) {
      state.rotationLon = normalizeLongitude(state.rotationLon + dt * 0.55);
      state.rotationLat += (10 - state.rotationLat) * Math.min(1, dt * 0.22);
      state.ambientZoom = 1;
    }
  }
  if (!isIdle) state.ambientZoom += (1 - state.ambientZoom) * (1 - Math.exp(-elapsed * 4));
  state.zoom += (state.targetZoom - state.zoom) * (reduceMotion ? 1 : 1 - Math.exp(-elapsed * 8));
}

function pauseGlobe() {
  if (globeFrameHandle === null) return;
  window.cancelAnimationFrame(globeFrameHandle);
  globeFrameHandle = null;
}

function resumeGlobe() {
  // History restores layout independently of queued observer/frame callbacks.
  // Reconcile the actual viewport before scheduling the first returned frame.
  pauseGlobe();
  const box = (globeStageElement || document.querySelector(".globe-stage"))?.getBoundingClientRect();
  state.globeVisible = Boolean(box && box.width > 0 && box.height > 0
    && box.bottom > 0 && box.top < window.innerHeight
    && box.right > 0 && box.left < window.innerWidth);
  if (state.globeVisible) wakeGlobe();
}

function wakeGlobe(resetClock = true) {
  // Finder events can arrive while the optional engine is still loading.
  // A missing renderer is not a WebGL failure until startup has concluded.
  if (!globeRenderer || globeFrameHandle !== null || globeContextLost || !state.globeVisible || document.hidden || state.typing) return;
  // Reset only when waking from rest; moving frames include rendering time.
  if (resetClock) lastFrame = performance.now();
  globeFrameHandle = window.requestAnimationFrame((now) => {
    globeFrameHandle = null;
    animateGlobe(now);
  });
}

function applyPendingGlobeDetail() {
  if (!globeRenderer || (!pendingDetailGeometry && !pendingDetailImage)) return;
  if (pendingDetailGeometry) {
    state.detailCountryFeatures = pendingDetailGeometry;
    state.detailLandRings = pendingDetailGeometry.flatMap((feature) => extractRings(feature.geometry));
    pendingDetailGeometry = null;
    state.detailGeometryReady = true;
    updateGlobeLandMask();
    if (state.focusedCountry) setCountryHighlight(state.focusedCountry);
  }
  if (pendingDetailImage) {
    earthDetailTextureImage = pendingDetailImage;
    pendingDetailImage = null;
    earthDetailTextureReady = true;
    refreshGlobeSurface();
  }
  const status = document.getElementById("globeDetailStatus");
  if (status && (state.detailGeometryReady || earthDetailTextureReady)) {
    status.textContent = earthDetailTextureReady ? "detailed · HD NASA" : "detailed boundaries";
  }
}

function animateGlobe(now) {
  if (globeContextLost) return;
  if (!state.globeVisible || document.hidden) {
    lastFrame = now;
    return;
  }
  const width = globeViewportWidth;
  const height = globeViewportHeight;
  advanceGlobe(now);

  const interactionSettled = !state.dragging
    && !state.pinching
    && Math.abs(state.velocityLon) < 0.22
    && Math.abs(state.velocityLat) < 0.22
    && Math.abs(state.targetZoom - state.zoom) < 0.025
    && state.targetLon === null;
  // Skip the extra texture and boundary uploads on a GPU already missing
  // its frame budget. The original map stays fully interactive at every zoom.
  if (interactionSettled && !state.mapUnderLoad) applyPendingGlobeDetail();
  if (interactionSettled && state.zoom > 1.35 && !state.mapUnderLoad) loadDetailGeometry();
  const detailTextureZoom = window.innerWidth <= 600 ? 2.7 : 2.15;
  if (interactionSettled && state.zoom > detailTextureZoom && !state.mapUnderLoad) loadDetailEarthImagery();

  const nextIsSatellite = state.targetZoom >= 5;
  if (nextIsSatellite !== state.nextIsSatellite) {
    state.nextIsSatellite = nextIsSatellite;
    const zoomButton = document.getElementById("zoomIn");
    zoomButton.title = nextIsSatellite ? "Satellite view" : "Zoom in";
    zoomButton.setAttribute("aria-label", zoomButton.title);
    globeStageElement.classList.toggle("satellite-next", nextIsSatellite);
  }
  const closeView = state.zoom > 1.9;
  if (closeView !== globeCloseViewActive) {
    globeCloseViewActive = closeView;
    (globeStageElement || document.querySelector(".globe-stage"))?.classList.toggle("is-close-view", closeView);
  }

  if (!renderThreeGlobe(width, height, now)) {
    reportGlobeUnavailable();
    return;
  }
  updateGlobeReadout(now);
  // Pointer events invalidate the next frame. Holding a stationary pointer
  // must not keep the GPU running, or compete with a vertical page scroll.
  if (state.dragging || (state.pinching && Math.abs(state.targetZoom - state.zoom) < .0001)) return;
  if (globeHasMotion(state)) wakeGlobe(false);
  else {
    state.velocityLon = 0; state.velocityLat = 0; state.zoom = state.targetZoom;
    globeStageElement?.classList.remove("is-globe-moving");
  }
}

function focusRegion(key, selectMatching = false) {
  wakeGlobe();
  state.clusterIds = [];
  renderClusterTray();
  const view = regionViews[key] || regionViews.world;
  state.targetLon = view.lon;
  state.targetLat = view.lat;
  state.targetZoom = view.zoom;
  state.velocityLon = 0;
  state.velocityLat = 0;
  state.focusPoint = null;
  state.focusedRegion = view.label;
  setCountryHighlight(null);
  document.getElementById("regionFocus").value = key in regionViews ? key : "world";
  state.interactionUntil = performance.now() + 6000;
  if (selectMatching) {
    state.selectedId = null;
    state.inspectorOpen = false;
    renderResourcePanel();
    renderResults();
    pinSignature = "";
    window.history.replaceState({}, "", clearResourceFromUrl(window.location.href));
  }
}

function renderClusterTray(currentMembers) {
  const tray = document.getElementById("globeClusterTray");
  if (!tray) return;
  if (!state.clusterIds.length && tray.hidden) return;
  const members = currentMembers || (state.clusterIds.length ? clusterMembers(state.clusterIds) : []);
  tray.hidden = !members.length;
  if (!members.length) {
    tray.innerHTML = "";
    return;
  }
  const visible = members.slice(0, 12);
  const rows = items => items.map(resource => `
      <button type="button" data-cluster-resource="${escapeHtml(resource.id)}" style="--cluster-accent:${categories[resource.category].color}">
        <i></i><span><strong>${escapeHtml(resource.name)}</strong><small>${escapeHtml(formatResourcePlace(resource))} · Published site</small></span>${icon.arrow}
      </button>
    `).join("");
  tray.innerHTML = `
    <div class="globe-cluster-tray__heading"><div><strong>${members.length} listings here</strong><span>Choose a service or resource finder</span></div><button type="button" data-close-cluster aria-label="Close grouped listings">${icon.close}</button></div>
    <button class="map-open-site" type="button" data-satellite="group" aria-haspopup="dialog">${icon.pin}<span>View group on satellite map</span>${icon.arrow}</button>
    <div class="globe-cluster-tray__list">${rows(visible)}</div>
    ${members.length > visible.length ? `<p>${members.length - visible.length} more become visible as you zoom closer.</p>
    <button type="button" data-more-in-group>Show more resources</button>` : ""}
  `;
  tray.scrollTop = 0;
  const more = tray.querySelector?.("[data-more-in-group]");
  if (!more) return;
  const list = tray.querySelector(".globe-cluster-tray__list");
  let count = visible.length;
  more.addEventListener("click", () => {
    const next = members.slice(count, count + 24);
    list.insertAdjacentHTML("beforeend", rows(next));
    list.children[count].focus();
    count += next.length;
    more.previousElementSibling.hidden = true;
    more.hidden = count === members.length;
  });
}

function clusterMembers(ids) {
  const byId = new Map(state.filtered.map(resource => [resource.id, resource]));
  return ids.map(id => byId.get(id)).filter(isMappableSite);
}

function focusCluster(ids) {
  wakeGlobe();
  const members = clusterMembers(ids);
  if (!members.length) return;
  state.clusterIds = members.map((resource) => resource.id);
  const centroid = members.reduce(
    (sum, resource) => sum.add(latLngVector(resource.lat, resource.lng, 1)),
    new THREE.Vector3()
  );
  if (centroid.lengthSq() < 1e-9) centroid.copy(latLngVector(members[0].lat, members[0].lng, 1));
  centroid.normalize();
  state.targetLon = Math.atan2(centroid.x, centroid.z) * 180 / Math.PI;
  const latitude = Math.asin(THREE.MathUtils.clamp(centroid.y, -1, 1)) * 180 / Math.PI;
  state.targetLat = Math.max(-65, Math.min(65, latitude));
  state.targetZoom = Math.min(maxGlobeZoom(), Math.max(state.targetZoom * 1.75, window.innerWidth <= 600 ? 2.8 : 3.4));
  state.velocityLon = 0;
  state.velocityLat = 0;
  state.focusPoint = { lat: latitude, lng: state.targetLon };
  state.focusedRegion = null;
  setCountryHighlight(null);
  document.getElementById("regionFocus").value = "focus";
  state.interactionUntil = performance.now() + 6000;
  renderClusterTray(members);
  document.querySelector("#globeClusterTray [data-close-cluster]")?.focus({ preventScroll: true });
  notify(`Showing ${members.length} listings in this area`);
}

function extractRings(geometry) {
  if (!geometry) return [];
  if (geometry.type === "Polygon") return geometry.coordinates;
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
  return [];
}

function ringContainsCoordinate(ring, lat, lng) {
  let inside = false;
  for (let current = 0, previous = ring.length - 1; current < ring.length; previous = current, current += 1) {
    // Bundled GeoJSON already splits polygons at the antimeridian. Wrapping
    // vertices around the query invents edges on the opposite side of Earth.
    const currentLng = ring[current][0];
    const previousLng = ring[previous][0];
    const currentLat = ring[current][1];
    const previousLat = ring[previous][1];
    const crossesLatitude = (currentLat > lat) !== (previousLat > lat);
    const boundaryLng = ((previousLng - currentLng) * (lat - currentLat)) / ((previousLat - currentLat) || Number.EPSILON) + currentLng;
    if (crossesLatitude && lng < boundaryLng) inside = !inside;
  }
  return inside;
}

function geometryContainsCoordinate(geometry, lat, lng) {
  // Normalize only the query; preserve the source edges and half-open ray rule.
  lng = normalizeLongitude(lng);
  const polygons = geometry?.type === "Polygon" ? [geometry.coordinates] : geometry?.coordinates || [];
  return polygons.some((polygon) => {
    if (!polygon.length || !ringContainsCoordinate(polygon[0], lat, lng)) return false;
    return !polygon.slice(1).some((hole) => ringContainsCoordinate(hole, lat, lng));
  });
}

function countryAtCoordinate(lat, lng) {
  const features = state.detailGeometryReady ? state.detailCountryFeatures : state.countryFeatures;
  return features.find((feature) => geometryContainsCoordinate(feature.geometry, lat, lng)) || null;
}

function selectCountryFromPointer(event) {
  if (!globeRenderer || !globeCamera || !globeWorld || !globeSurface) return;
  const rect = globeRenderer.domElement.getBoundingClientRect();
  globePointerNdc.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1
  );
  globeWorld.updateMatrixWorld(true);
  globeCamera.updateMatrixWorld(true);
  globeRaycaster.params.Points.threshold = pointPickThresholdWorld({
    pointerType: event.pointerType,
    zoom: state.zoom,
    cameraDistance: globeCamera.position.z,
    fov: globeCamera.fov,
    viewportHeight: rect.height
  });
  globeRaycaster.setFromCamera(globePointerNdc, globeCamera);
  const pointOnSphere = globeRaycaster.ray.intersectSphere(globeUnitSphere, globeProjectionVector);
  const surfaceHit = pointOnSphere && {
    distance: globeRaycaster.ray.origin.distanceTo(pointOnSphere),
    point: pointOnSphere.clone()
  };
  const hits = globeServicePoints ? globeRaycaster.intersectObject(globeServicePoints, false) : [];
  // Choose the nearest visible screen point, not whichever candidate happens
  // to sit closest to the camera along a broad picking ray.
  const pointHit = hits.map((hit) => {
    const resource = globeServicePoints.userData.resources?.[hit.index];
    const point = resource && projectResourceGlobePoint(resource, rect.width, rect.height);
    if (!point || !globePointVisible(point.z, globeCamera.position.z)) return null;
    if (surfaceHit && hit.distance > surfaceHit.distance + 0.018) return null;
    return { ...hit, screenDistance: Math.hypot(point.x - (event.clientX - rect.left), point.y - (event.clientY - rect.top)) };
  }).filter(Boolean).sort((a, b) => a.screenDistance - b.screenDistance)[0];

  if (pointHit && (!surfaceHit || pointHit.distance <= surfaceHit.distance + 0.018)) {
    const resource = globeServicePoints.userData.resources?.[pointHit.index];
    if (resource) {
      const cluster = lastPinClusters.find(candidate => candidate.index === pointHit.index);
      if (cluster?.members.length > 1) focusCluster(cluster.members.map((member) => member.id));
      else setSelected(resource.id, true, "panel");
      return;
    }
  }

  if (!surfaceHit) return;
  globeInverseWorldMatrix.copy(globeWorld.matrixWorld).invert();
  globeProjectionVector.copy(surfaceHit.point).applyMatrix4(globeInverseWorldMatrix).normalize();
  const lat = Math.asin(THREE.MathUtils.clamp(globeProjectionVector.y, -1, 1)) * 180 / Math.PI;
  const lng = Math.atan2(globeProjectionVector.x, globeProjectionVector.z) * 180 / Math.PI;
  const country = countryAtCoordinate(lat, lng);
  if (!country) return;

  const featureName = country.properties.NAME;
  const displayName = resourceCountryForFeature(featureName);
  const matches = rankResourcesForLocation(
    state.mapSites.filter((resource) => featureNameForCountry(resource.country) === featureName),
    { lat, lng },
    displayName,
    state.query
  );

  document.getElementById("regionFocus").value = "focus";
  if (matches.length) {
    setSelected(matches[0].id, false, false);
    focusGlobeOn(matches[0]);
    notify(`${displayName}: ${matches.length} ${matches.length === 1 ? "listed service" : "listed services"}`);
    return;
  }

  state.selectedId = null;
  state.inspectorOpen = false;
  const countryView = featureGlobeView(country, { lat, lng });
  state.targetLon = countryView.lng;
  state.targetLat = Math.max(-70, Math.min(70, countryView.lat));
  state.targetZoom = window.innerWidth <= 600 ? Math.min(1.06, countryView.zoom) : countryView.zoom;
  state.velocityLon = 0;
  state.velocityLat = 0;
  state.focusPoint = { lat: countryView.lat, lng: countryView.lng };
  state.focusedRegion = null;
  setCountryHighlight(displayName);
  state.interactionUntil = performance.now() + 7000;
  renderResourcePanel();
  renderResults();
  pinSignature = "";
  window.history.replaceState({}, "", clearResourceFromUrl(window.location.href));
  notify(`No listed services in ${displayName} match the current filters`);
}

async function loadDetailGeometry() {
  if (!globeRenderer || state.detailGeometryRequested) return;
  state.detailGeometryRequested = true;
  const status = document.getElementById("globeDetailStatus");
  if (navigator.connection?.saveData) {
    if (status) status.textContent = "Standard boundaries · Data Saver";
    return;
  }
  if (status) status.textContent = "Loading detailed boundaries…";
  try {
    const response = await fetch("/data/countries-detail.geojson", { cache: "force-cache" });
    if (!response.ok) throw new Error(`Detailed map data returned ${response.status}`);
    const data = await response.json();
    pendingDetailGeometry = data.features;
    wakeGlobe();
  } catch (error) {
    console.warn("High-detail Natural Earth geometry could not be loaded.", error);
    if (status) status.textContent = "Standard boundaries";
  }
}

function loadLandGeometry() {
  if (landGeometryReady) return Promise.resolve(true);
  if (landGeometryPromise) return landGeometryPromise;
  // Location lookup and map recovery share one request. Bound a stalled body as
  // well as its headers so explicit location still works when map data is down.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  landGeometryPromise = (async () => {
    try {
      const response = await fetch("/data/countries.geojson", { signal: controller.signal });
      if (!response.ok) throw new Error(`Map data returned ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data.features) || !data.features.length) throw new Error("Map data has no country features");
      const rings = data.features.flatMap((feature) => extractRings(feature.geometry));
      state.countryFeatures = data.features;
      state.landRings = rings;
      landGeometryReady = true;
      if (globeRenderer) {
        updateGlobeLandMask();
        wakeGlobe();
      }
      if (state.userLocation && !state.userCountry) {
        const feature = countryAtCoordinate(state.userLocation.lat, state.userLocation.lng);
        state.userCountry = feature ? resourceCountryForFeature(feature.properties.NAME) : null;
        updateFilters();
      }
      const resource = selectedResource();
      if (resource && state.focusPoint) focusGlobeOn(resource);
      return true;
    } catch (error) {
      console.error("Natural Earth geometry could not be loaded.", error);
      notify("Base map could not be loaded; aid locations remain available.");
      return false;
    } finally {
      clearTimeout(timeout);
      landGeometryPromise = null;
    }
  })();
  return landGeometryPromise;
}

function bindEvents() {
  const searchInput = document.getElementById("resourceSearch");
  let pendingSearchValue = state.query;
  let composingSearch = false;
  let placeComposing = false;
  const placeInput = document.getElementById("resourcePlace");
  const draftPlace = () => placeInput ? sanitizeFinderQuery(placeInput.value) : state.place;
  hasPendingSearch = () => composingSearch || placeComposing || pendingSearchValue !== state.query || draftPlace() !== state.place;
  let searchRevision = 0;
  let searchFilterTimer = null;
  let searchHistoryTimer = null;
  let preparationNoticeTimer = null;
  const showSearchPreparation = (revision) => {
    if (searchPreparation.prepared || !hasPendingSearch() || composingSearch || placeComposing || (!pendingSearchValue && !draftPlace())) return;
    const count = document.getElementById("resultCount");
    const status = document.getElementById("searchStatus");
    const badge = document.getElementById("matchingResultCount");
    count.textContent = status.textContent = "Preparing search…";
    if (badge) badge.textContent = "Preparing…";
    if (preparationNoticeTimer !== null) window.clearTimeout(preparationNoticeTimer);
    preparationNoticeTimer = window.setTimeout(() => {
      if (revision === searchRevision && !searchPreparation.prepared) {
        count.textContent = status.textContent = "Search is still preparing. You can keep typing or browse the directory.";
        if (badge) badge.textContent = "Still preparing…";
      }
    }, 3000);
  };
  refreshSearchPreparation = () => showSearchPreparation(searchRevision);
  cancelPendingSearch = () => {
    composingSearch = false;
    placeComposing = false;
    searchRevision += 1;
    if (searchFilterTimer !== null) window.clearTimeout(searchFilterTimer);
    if (searchHistoryTimer !== null) window.clearTimeout(searchHistoryTimer);
    searchFilterTimer = searchHistoryTimer = null;
    pendingSearchValue = "";
    if (preparationNoticeTimer !== null) window.clearTimeout(preparationNoticeTimer);
    preparationNoticeTimer = null;
  };
  const commitSearchHistory = () => {
    searchHistoryTimer = null;
    writeFinderHistory("push");
  };
  const scheduleSearchHistory = () => {
    if (searchHistoryTimer !== null) window.clearTimeout(searchHistoryTimer);
    searchHistoryTimer = window.setTimeout(commitSearchHistory, 640);
  };
  const runSearch = async (commit, force = false) => {
    if (composingSearch || placeComposing) return;
    if (searchFilterTimer !== null) window.clearTimeout(searchFilterTimer);
    searchFilterTimer = null;
    const revision = ++searchRevision;
    const current = () => revision === searchRevision;
    const query = pendingSearchValue;
    const place = draftPlace();
    if (force || query !== state.query || place !== state.place) {
      searchPreparation.prioritize();
      showSearchPreparation(revision);
      await searchPreparation.ready;
      if (!current()) return;
      await prepareFinderRanking(query, place, current);
      if (!current()) return;
      if (preparationNoticeTimer !== null) window.clearTimeout(preparationNoticeTimer);
      preparationNoticeTimer = null;
      state.query = query;
      state.place = place;
      updateFilters();
    }
    if (commit) {
      if (searchHistoryTimer !== null) window.clearTimeout(searchHistoryTimer);
      commitSearchHistory();
    } else scheduleSearchHistory();
  };
  const commitPendingSearch = () => runSearch(true);
  const flushSearchFilter = () => runSearch(false);
  const scheduleSearchFilter = (value) => {
    if (value === state.query && draftPlace() === state.place && preparationNoticeTimer !== null) {
      cancelPendingSearch();
      pendingSearchValue = value;
      updateFilters();
      return;
    }
    searchPreparation.prioritize();
    searchRevision += 1;
    pendingSearchValue = value;
    if (searchFilterTimer !== null) window.clearTimeout(searchFilterTimer);
    searchFilterTimer = window.setTimeout(flushSearchFilter, 48);
  };
  const queueSearchInput = () => {
    // Leave the draft and caret alone: trimming each keystroke removes the
    // space needed to type a second word. Only matching/history normalize it.
    if (searchInput.value.length > FINDER_QUERY_LIMIT) {
      const { selectionStart, selectionEnd } = searchInput;
      searchInput.value = searchInput.value.slice(0, FINDER_QUERY_LIMIT);
      searchInput.setSelectionRange(Math.min(selectionStart, FINDER_QUERY_LIMIT), Math.min(selectionEnd, FINDER_QUERY_LIMIT));
    }
    document.getElementById("clearSearch").hidden = !searchInput.value;
    scheduleSearchFilter(sanitizeFinderQuery(searchInput.value));
  };
  // Expensive graphics frames can otherwise block the next keystroke.
  // Repaint the new selection once typing settles, or on explicit map use.
  let quietTimer;
  const resumeAfterInput = () => {
    if (!state.typing) return;
    clearTimeout(quietTimer);
    state.typing = false;
    wakeGlobe();
  };
  const deferMapFrame = () => {
    clearTimeout(quietTimer);
    state.typing = true;
    pauseGlobe();
    quietTimer = setTimeout(resumeAfterInput, 400);
  };
  for (const field of [searchInput, placeInput]) field?.addEventListener("input", deferMapFrame);
  const mapStage = document.querySelector(".globe-stage");
  mapStage?.addEventListener("pointerdown", resumeAfterInput, { passive: true });
  mapStage?.addEventListener("focusin", resumeAfterInput);
  if (placeInput) {
    const applyIntent = () => {
      pendingSearchValue = sanitizeFinderQuery(searchInput.value);
      return runSearch(true, true);
    };
    finderIntentControls = mountSearchIntentControls({
      container: searchInput.closest(".finder-search"), queryInput: searchInput, placeInput,
      onChange: applyIntent
    });
    finderIntentControls.restore(initialFinderHistory?.postalArea);
    finderIntentControls.render();
    if (initialFinderHistory?.postalArea) updateFilters();
    const queuePlaceInput = () => {
      // Cancel a pending permission response before it can replace manual input.
      if (draftPlace() && (state.userLocation || document.getElementById("locateMe")?.classList.contains("is-loading"))) {
        clearUserLocation();
      }
      scheduleSearchFilter(sanitizeFinderQuery(searchInput.value));
    };
    placeInput.addEventListener("compositionstart", () => { placeComposing = true; searchRevision++; });
    placeInput.addEventListener("compositionend", () => {
      placeComposing = false;
      queuePlaceInput();
    });
    placeInput.addEventListener("input", event => {
      if (!event.isComposing && !placeComposing) queuePlaceInput();
    });
    placeInput.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) commitPendingSearch();
    });
    placeInput.addEventListener("blur", commitPendingSearch);
  }
  searchInput.addEventListener("compositionstart", () => {
    const wasPreparing = preparationNoticeTimer !== null;
    cancelPendingSearch();
    pendingSearchValue = state.query;
    composingSearch = true;
    if (wasPreparing) updateFilters();
  });
  searchInput.addEventListener("compositionend", () => {
    composingSearch = false;
    queueSearchInput();
  });
  searchInput.addEventListener("input", (event) => {
    // The IME owns the draft until compositionend, including its Enter/Escape.
    document.getElementById("clearSearch").hidden = !searchInput.value;
    if (event.isComposing || composingSearch) return;
    queueSearchInput();
  });
  searchInput.addEventListener("keydown", (event) => {
    if (event.isComposing || composingSearch || event.keyCode === 229) return;
    if (event.key === "Enter") {
      commitPendingSearch();
      return;
    }
    if (event.key !== "Escape" || (!state.query && !pendingSearchValue && !searchInput.value)) return;
    cancelPendingSearch();
    state.query = "";
    searchInput.value = "";
    updateFilters();
    writeFinderHistory("push");
  });
  searchInput.addEventListener("focus", () => searchPreparation.prioritize());
  searchInput.addEventListener("blur", commitPendingSearch);
  // A native fragment change dispatches popstate. Finish this draft first so
  // activating View results during a search cannot restore the previous query.
  const jump = document.getElementById("jumpResults");
  jump?.addEventListener("click", async event => {
    if (!hasPendingSearch() || composingSearch || placeComposing || event.defaultPrevented ||
        event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    const pending = commitPendingSearch();
    const revision = searchRevision;
    await pending;
    if (revision === searchRevision && !hasPendingSearch()) jump.click();
  });
  document.getElementById("clearSearch").addEventListener("click", () => {
    cancelPendingSearch();
    state.query = "";
    searchInput.value = "";
    searchInput.focus();
    updateFilters();
    writeFinderHistory("push");
  });

  let catalogFilterFrame = null;
  const scheduleCatalogFilterUpdate = () => {
    if (catalogFilterFrame !== null) return;
    catalogFilterFrame = requestAnimationFrame(() => {
      catalogFilterFrame = null;
      updateFilters();
      writeFinderHistory("push");
    });
  };

  document.getElementById("layerList").addEventListener("rwn:select-need", (event) => {
    const type = event.detail?.type;
    if (type !== "all" && !resourceTypes.includes(type)) return;
    state.activeTypes = type === "all" ? createInitialTypeSet() : new Set([type]);
    scheduleCatalogFilterUpdate();
  });

  document.getElementById("layerList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-type]");
    if (!button) return;
    const type = button.dataset.type;
    if (state.activeTypes.has(type)) state.activeTypes.delete(type);
    else state.activeTypes.add(type);
    scheduleCatalogFilterUpdate();
  });

  document.getElementById("toggleAll").addEventListener("click", () => {
    state.activeTypes = state.activeTypes.size === resourceTypes.length ? new Set() : createInitialTypeSet();
    scheduleCatalogFilterUpdate();
  });

  document.querySelector(".access-switch").addEventListener("click", (event) => {
    const button = event.target.closest("[data-access]");
    if (!button) return;
    state.accessMode = button.dataset.access;
    scheduleCatalogFilterUpdate();
  });

  document.getElementById("openInspector").addEventListener("click", () => {
    if (!selectedResource()) return;
    state.inspectorOpen = true;
    renderResourcePanel();
  });

  document.getElementById("resourceGrid").addEventListener("click", (event) => {
    const button = event.target.closest("[data-resource-id]");
    if (button) setSelected(button.dataset.resourceId, true, "map");
    if (event.target.closest("#clearFinderFilters")) clearFinderFilters();
  });

  document.getElementById("pinLayer").addEventListener("click", (event) => {
    const cluster = event.target.closest(".globe-cluster");
    if (cluster) {
      const group = lastPinClusters.find(item => item.members[0].id === cluster.dataset.globeKey);
      if (group) focusCluster(group.members.map(resource => resource.id));
      return;
    }
    const button = event.target.closest("[data-pin-id]");
    if (button) setSelected(button.dataset.pinId);
  });

  root.addEventListener("click", event => {
    const control = event.target.closest("[data-satellite]");
    if (control) openSatellite(control.dataset.satellite);
  });

  const clusterTray = document.getElementById("globeClusterTray");
  const closeGroup = () => {
    state.clusterIds = [];
    renderClusterTray();
    document.getElementById("globeCanvas").focus({ preventScroll: true });
  };
  clusterTray.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      closeGroup();
    }
  });
  clusterTray.addEventListener("click", (event) => {
    if (event.target.closest("[data-close-cluster]")) return closeGroup();
    const button = event.target.closest("[data-cluster-resource]");
    if (button) {
      setSelected(button.dataset.clusterResource);
      document.getElementById("resourcePanelHeading")?.focus({ preventScroll: true });
    }
  });

  document.getElementById("showMoreResults").addEventListener("click", () => {
    state.visibleResults = Math.min(state.filtered.length, state.visibleResults + initialResultCount());
    renderResults();
  });

  window.addEventListener("pageshow", refreshSavedResources);
  window.addEventListener("storage", (event) => {
    if (event.key === SAVED_RESOURCES_KEY || event.key === null) refreshSavedResources();
  });
  document.getElementById("toggleSaved").addEventListener("click", () => {
    state.savedOnly = !state.savedOnly;
    if (state.savedOnly) state.savedIds = loadSavedResources();
    updateFilters();
    writeFinderHistory("push");
  });
  document.getElementById("retrySavedServices").addEventListener("click", refreshSavedResources);
  document.getElementById("downloadDirectory").addEventListener("click", downloadDirectory);
  document.getElementById("clearBrowserData").addEventListener("click", () => {
    try {
      clearSavedResources();
      window.localStorage.removeItem(RESOURCE_TOPICS_KEY);
    } catch {
      notify("Browser data could not be cleared. Check this browser’s storage settings and try again.");
      return;
    }
    state.savedIds.clear();
    state.savedIds = loadSavedResources();
    state.savedOnly = false;
    clearUserLocation();
    notify("Saved services, topics and location sorting cleared");
  });
  window.addEventListener("rwn:offline-unavailable", () => {
    notify("Offline saving is unavailable. The directory still works online.");
  });

  document.getElementById("clearLocation").addEventListener("click", () => {
    clearUserLocation();
    notify("Location sorting cleared");
  });

  document.getElementById("locationRecovery").addEventListener("click", (event) => {
    if (event.target.closest("#retryLocation")) document.getElementById("locateMe")?.click();
  });

  document.getElementById("locateMe").addEventListener("click", () => {
    const button = document.getElementById("locateMe");
    if (button.classList.contains("is-loading")) return;
    if (state.userLocation) {
      focusGlobeNearUser();
      notify("Globe recentered on your approximate location");
      return;
    }
    if (!navigator.geolocation) {
      state.locationRecovery = "Location is not available in this browser. Search by city, ZIP or postcode instead.";
      state.locationRetryAvailable = false;
      renderLocationState();
      notify("Location is not available in this browser");
      return;
    }
    state.locationRecovery = "";
    state.locationRetryAvailable = false;
    const requestGeneration = ++locationRequestGeneration;
    button.classList.add("is-loading");
    button.innerHTML = `${icon.locate}<span>Finding your location…</span>`;
    navigator.geolocation.getCurrentPosition(async (position) => {
      if (requestGeneration !== locationRequestGeneration) return;
      // Fallback search needs country boundaries only after location is granted.
      await loadLandGeometry();
      if (requestGeneration !== locationRequestGeneration) return;
      state.userLocation = { lat: position.coords.latitude, lng: position.coords.longitude };
      state.userLocationAccuracy = Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null;
      const feature = countryAtCoordinate(state.userLocation.lat, state.userLocation.lng);
      state.userCountry = feature ? resourceCountryForFeature(feature.properties.NAME) : isLikelyUnitedStatesPoint(state.userLocation) ? "United States" : null;
      updateFilters();
      focusGlobeNearUser();
      if (state.userCountry === "United States") {
        button.innerHTML = `${icon.locate}<span>Loading current services…</span>`;
        await loadLiveResourcesNearUser();
      }
      if (requestGeneration !== locationRequestGeneration) return;
      button.classList.remove("is-loading");
      renderLocationState();
      const nearest = state.mapSites.find((resource) => {
        const distance = resourceDistanceKm(state.userLocation, resource);
        return distance !== null && distance <= 250;
      }) || state.filtered.find((resource) => resource.locationPrecision !== "address" && !isExactServiceSite(resource) && resource.country === state.userCountry) || state.filtered[0];
      if (nearest) setSelected(nearest.id, false, false);
      focusGlobeNearUser();
      const nearby = nearbyExactCount();
      notify(nearby ? `Found ${nearby.toLocaleString()} service ${nearby === 1 ? "location" : "locations"} within 250 km` : "No service location is listed nearby yet. Showing regional resource finders next.");
    }, (error) => {
      if (requestGeneration !== locationRequestGeneration) return;
      button.classList.remove("is-loading");
      state.locationRecovery = error.code === 1
        ? "Location permission was not granted. Search by city, ZIP or postcode instead, or change this site’s location permission in your browser settings."
        : "We could not get a nearby location. Try again, check browser settings, or search by city, ZIP or postcode instead.";
      state.locationRetryAvailable = Boolean(navigator.geolocation);
      renderLocationState();
      notify(error.code === 1 ? "Location permission was not granted" : "A nearby location was not available; try again or search by place");
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  });

  const canvas = document.getElementById("globeCanvas");
  const globeStage = canvas.closest(".globe-stage");
  const isGlobeChrome = (target) => target instanceof Element && Boolean(target.closest(".globe-meta, .globe-controls, .globe-readout, .globe-legend, .atlas-key, .globe-cluster-tray, .globe-fallback, .globe-empty, #globeHelp"));

  const prepareGlobeInteraction = () => {
    wakeGlobe();
    state.clusterIds = [];
    renderClusterTray();
    state.targetLon = null;
    state.targetLat = null;
    state.velocityLon = 0;
    state.velocityLat = 0;
    state.focusPoint = null;
    state.focusedRegion = null;
    setCountryHighlight(null);
    document.getElementById("regionFocus").value = "focus";
    state.interactionUntil = performance.now() + 6000;
  };

  // Touch Events own touch input on both Safari and browsers that also emit
  // Pointer Events. Running both streams caused competing pinch baselines and
  // release state. Pointer Events here own only mouse and pen input.
  globeStage.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" || event.button !== 0 || activeGlobePointers.size) return;
    if (event.target !== canvas && !event.target.closest(".globe-pin")) return;
    activeGlobePointers.set(event.pointerId, event.target.closest(".globe-pin"));
    try { globeStage.setPointerCapture(event.pointerId); } catch {}
    state.dragging = true;
    state.pinching = false;
    state.pointerX = state.pointerStartX = event.clientX;
    state.pointerY = state.pointerStartY = event.clientY;
    state.pointerMoved = false;
    state.pointerTime = event.timeStamp || performance.now();
    markGlobeEngaged();
    prepareGlobeInteraction();
  });

  globeStage.addEventListener("pointermove", (event) => {
    if (!activeGlobePointers.has(event.pointerId) || !state.dragging) return;
    if (!state.pointerMoved && Math.hypot(event.clientX - state.pointerStartX, event.clientY - state.pointerStartY) <= 5) return;
    state.pointerMoved = true;
    const interactionScale = 1 / Math.pow(Math.max(1, state.zoom), 0.72);
    const lonDelta = -(event.clientX - state.pointerX) * 0.30 * interactionScale;
    const latDelta = (event.clientY - state.pointerY) * 0.22 * interactionScale;
    state.rotationLon = normalizeLongitude(state.rotationLon + lonDelta);
    state.rotationLat = clampGlobeLatitude(state.rotationLat + latDelta);
    const pointerNow = event.timeStamp || performance.now();
    const pointerDt = Math.max(8, Math.min(40, pointerNow - (state.pointerTime || pointerNow - 16))) / 1000;
    state.velocityLon = reduceMotion ? 0 : Math.max(-95, Math.min(95, state.velocityLon * 0.58 + lonDelta / pointerDt * 0.42));
    state.velocityLat = reduceMotion ? 0 : Math.max(-65, Math.min(65, state.velocityLat * 0.58 + latDelta / pointerDt * 0.42));
    state.pointerTime = pointerNow;
    state.pointerX = event.clientX;
    state.pointerY = event.clientY;
    wakeGlobe();
  });

  const finishGlobePointer = (event, cancelled = false) => {
    if (!activeGlobePointers.has(event.pointerId)) return;
    const shouldSelect = !cancelled && !state.pointerMoved;
    const marker = activeGlobePointers.get(event.pointerId);
    activeGlobePointers.delete(event.pointerId);
    try { globeStage.releasePointerCapture(event.pointerId); } catch {}
    state.dragging = false;
    state.pointerMoved = false;
    if (cancelled || (event.timeStamp || performance.now()) - state.pointerTime > 100) {
      state.velocityLon = 0;
      state.velocityLat = 0;
    }
    // Stage capture routes the native click away from its original button.
    // Keep the full marker hit area while allowing a drag to start there.
    if (shouldSelect && marker) marker.click();
    else if (shouldSelect) selectCountryFromPointer(event);
    wakeGlobe();
  };
  globeStage.addEventListener("pointerup", (event) => finishGlobePointer(event));
  globeStage.addEventListener("pointercancel", (event) => finishGlobePointer(event, true));
  globeStage.addEventListener("lostpointercapture", (event) => finishGlobePointer(event, true));

  let touchState = null;
  const mapTouches = (touches) => Array.from(touches).filter((touch) => globeStage.contains(touch.target) && !isGlobeChrome(touch.target));
  const touchListDistance = (touches) => Math.hypot(touches[1].clientX - touches[0].clientX, touches[1].clientY - touches[0].clientY);
  const beginTouch = (touch, hadMultiple = false) => ({
    identifier: touch.identifier,
    startX: touch.clientX, startY: touch.clientY,
    lastX: touch.clientX, lastY: touch.clientY,
    startedOnCanvas: touch.target === canvas,
    intent: "pending", moved: hadMultiple, hadMultiple
  });
  const beginTouchPinch = (touches) => {
    touchState = { intent: "pinch", moved: true, hadMultiple: true,
      pinchStartDistance: touchListDistance(touches), pinchStartZoom: state.targetZoom };
    state.pinching = true;
    state.dragging = false;
    state.pointerMoved = true;
    markGlobeEngaged();
    prepareGlobeInteraction();
  };
  const preventNativePagePinch = (event) => {
    if (touchState?.intent === "pinch") event.preventDefault();
  };
  globeStage.addEventListener("gesturestart", preventNativePagePinch, { passive: false });
  globeStage.addEventListener("gesturechange", preventNativePagePinch, { passive: false });
  globeStage.addEventListener("gestureend", preventNativePagePinch, { passive: false });

  globeStage.addEventListener("touchstart", (event) => {
    if (isGlobeChrome(event.target)) return;
    const touches = mapTouches(event.touches);
    state.touching = touches.length > 0;
    if (touches.length > 1) {
      beginTouchPinch(touches);
      event.preventDefault();
    } else if (touches.length === 1 && !touchState) {
      touchState = beginTouch(touches[0]);
    }
  }, { passive: false });
  globeStage.addEventListener("touchmove", (event) => {
    if (!touchState) return;
    const touches = mapTouches(event.touches);
    if (touches.length > 1) {
      if (touchState.intent !== "pinch") beginTouchPinch(touches);
      state.targetZoom = pinchZoom(touchState.pinchStartZoom, touchState.pinchStartDistance,
        touchListDistance(touches), MIN_GLOBE_ZOOM, maxGlobeZoom());
      state.interactionUntil = performance.now() + 5000;
      wakeGlobe();
      event.preventDefault();
      return;
    }
    const touch = touches[0];
    if (!touch) return;
    if (touchState.intent === "pinch") {
      state.pinching = false;
      touchState = beginTouch(touch, true);
    }
    if (Math.hypot(touch.clientX - touchState.startX, touch.clientY - touchState.startY) > 6) touchState.moved = true;
    if (touchState.intent === "pending") {
      const intent = classifyGlobeDragIntent(touch.clientX - touchState.startX, touch.clientY - touchState.startY);
      touchState.intent = intent;
      if (intent !== "rotate") return;
      state.dragging = true;
      state.pinching = false;
      markGlobeEngaged();
      prepareGlobeInteraction();
    }
    if (touchState.intent !== "rotate") return;
    const interactionScale = 1 / Math.pow(Math.max(1, state.zoom), 0.72);
    state.rotationLon = normalizeLongitude(state.rotationLon - (touch.clientX - touchState.lastX) * 0.30 * interactionScale);
    state.rotationLat = clampGlobeLatitude(state.rotationLat + (touch.clientY - touchState.lastY) * 0.22 * interactionScale);
    state.pointerMoved = true;
    state.interactionUntil = performance.now() + 5000;
    touchState.lastX = touch.clientX;
    touchState.lastY = touch.clientY;
    wakeGlobe();
    event.preventDefault();
  }, { passive: false });
  globeStage.addEventListener("touchend", (event) => {
    if (!touchState) return;
    const touches = mapTouches(event.touches);
    state.touching = touches.length > 0;
    if (touches.length > 1) { beginTouchPinch(touches); return; }
    state.dragging = false;
    state.pinching = false;
    state.velocityLon = 0;
    state.velocityLat = 0;
    if (touches.length === 1) {
      touchState = beginTouch(touches[0], true);
    } else {
      const released = Array.from(event.changedTouches).find((touch) => touch.identifier === touchState.identifier);
      const tap = released && touchState.startedOnCanvas && !touchState.moved && !touchState.hadMultiple;
      touchState = null;
      if (tap) {
        markGlobeEngaged();
        prepareGlobeInteraction();
        selectCountryFromPointer({ clientX: released.clientX, clientY: released.clientY, pointerType: "touch" });
      }
    }
    state.pointerMoved = false;
    wakeGlobe();
  }, { passive: true });

  const resetGlobeInput = () => {
    const captured = [...activeGlobePointers.keys()];
    activeGlobePointers.clear();
    for (const id of captured) { try { globeStage.releasePointerCapture(id); } catch {} }
    touchState = null;
    state.touching = false;
    state.dragging = false;
    state.pinching = false;
    state.pointerMoved = false;
    state.velocityLon = 0;
    state.velocityLat = 0;
    wheelOwner = null;
    lastWheelTime = 0;
    wakeGlobe();
  };
  globeStage.addEventListener("touchcancel", resetGlobeInput, { passive: true });
  canvas.addEventListener("webglcontextlost", resetGlobeInput);
  window.addEventListener("blur", resetGlobeInput);
  window.addEventListener("pagehide", resetGlobeInput);
  window.addEventListener("popstate", resetGlobeInput);
  document.addEventListener("visibilitychange", () => { if (document.hidden) resetGlobeInput(); });

  // Wheel ownership is decided per gesture from its shape, so the page keeps
  // scrolling normally and the map only claims the wheel when the visitor
  // clearly means the map. See src/utils/globe-zoom.js for the rules.
  let wheelOwner = null;
  let lastWheelTime = 0;
  globeStage.addEventListener("wheel", (event) => {
    const now = event.timeStamp || performance.now();
    // Never interfere with the globe's own scrollable chrome.
    if (isGlobeChrome(event.target)) return;
    const doc = document.documentElement;
    const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
    const intent = classifyWheelIntent({
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      engaged: globeEngaged,
      pageAtTop: window.scrollY <= 1,
      pageAtBottom: window.scrollY >= maxScroll - 1,
      activeOwner: wheelOwner,
      timeSinceLastWheel: now - lastWheelTime
    });
    lastWheelTime = now;
    wheelOwner = intent;
    if (intent !== "zoom") return;
    event.preventDefault();
    // Horizontal gestures carry their magnitude in deltaX; a rightward swipe
    // (positive deltaX) zooms in, matching how map surfaces behave elsewhere.
    const zoomDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : -event.deltaX;
    const pixels = zoomDelta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1);
    const factor = wheelZoomFactor(pixels, { precise: event.ctrlKey || event.metaKey });
    zoomTowardPointer(factor, event.clientX, event.clientY);
    state.interactionUntil = performance.now() + 5000;
  }, { passive: false });
  globeStage.addEventListener("dblclick", (event) => {
    if (event.target !== canvas && event.target !== globeStage) return;
    markGlobeEngaged();
    zoomTowardPointer(1.6, event.clientX, event.clientY);
    state.interactionUntil = performance.now() + 5000;
  });
  canvas.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "=", "-", "_", "Home", " "].includes(event.key)) return;
    markGlobeEngaged();
    const baseStep = event.shiftKey ? 12 : 5;
    const step = baseStep / Math.pow(Math.max(1, state.zoom), 0.7);
    if (event.key === "ArrowLeft") state.rotationLon = normalizeLongitude(state.rotationLon - step);
    else if (event.key === "ArrowRight") state.rotationLon = normalizeLongitude(state.rotationLon + step);
    else if (event.key === "ArrowUp") state.rotationLat = clampGlobeLatitude(state.rotationLat + step);
    else if (event.key === "ArrowDown") state.rotationLat = clampGlobeLatitude(state.rotationLat - step);
    else if (event.key === "+" || event.key === "=") {
      if (state.targetZoom >= 5) { event.preventDefault(); return openSatellite(); }
      state.targetZoom = Math.min(maxGlobeZoom(), state.targetZoom * 1.57);
    }
    else if (event.key === "-" || event.key === "_") state.targetZoom = Math.max(MIN_GLOBE_ZOOM, state.targetZoom / 1.57);
    else if (event.key === "Home") {
      focusRegion("world");
      event.preventDefault();
      return;
    }
    else if (event.key === " ") {
      state.autoRotate = !state.autoRotate;
      state.interactionUntil = 0;
      const motionButton = document.getElementById("toggleMotion");
      motionButton.innerHTML = state.autoRotate ? icon.pause : icon.play;
      motionButton.title = state.autoRotate ? "Pause globe rotation" : "Resume globe rotation";
      motionButton.setAttribute("aria-label", motionButton.title);
      event.preventDefault();
      return;
    }
    else return;
    state.targetLon = null;
    state.targetLat = null;
    state.focusPoint = null;
    state.focusedRegion = null;
    setCountryHighlight(null);
    document.getElementById("regionFocus").value = "focus";
    state.interactionUntil = performance.now() + 5000;
    event.preventDefault();
  });

  document.getElementById("zoomIn").addEventListener("click", () => {
    markGlobeEngaged();
    if (state.targetZoom >= 5) return openSatellite();
    const step = 1.57;
    state.targetZoom = Math.min(maxGlobeZoom(), state.targetZoom * step);
    state.interactionUntil = performance.now() + 5000;
  });
  document.getElementById("zoomOut").addEventListener("click", () => {
    markGlobeEngaged();
    const step = 1.57;
    state.targetZoom = Math.max(MIN_GLOBE_ZOOM, state.targetZoom / step);
    state.interactionUntil = performance.now() + 5000;
  });
  document.getElementById("resetGlobe").addEventListener("click", () => {
    document.getElementById("regionFocus").value = "world";
    focusRegion("world");
  });
  document.getElementById("northGlobe").addEventListener("click", () => {
    wakeGlobe();
    state.targetLon = state.rotationLon;
    state.targetLat = 0;
    state.velocityLat = 0;
    state.interactionUntil = performance.now() + 5000;
  });
  document.getElementById("regionFocus").addEventListener("change", (event) => focusRegion(event.target.value, true));
  document.getElementById("toggleMotion").addEventListener("click", (event) => {
    wakeGlobe();
    state.autoRotate = !state.autoRotate;
    event.currentTarget.innerHTML = state.autoRotate ? icon.pause : icon.play;
    event.currentTarget.title = state.autoRotate ? "Pause globe rotation" : "Resume globe rotation";
    event.currentTarget.setAttribute("aria-label", event.currentTarget.title);
    state.interactionUntil = 0;
  });
  document.getElementById("retryGlobe")?.addEventListener("click", () => {
    const context = globeRenderer?.getContext();
    if (context?.isContextLost()) {
      // Wait for the browser's restored event before rebuilding or claiming
      // recovery; constructing a renderer cannot revive a lost context.
      globeContextRecoveryExtension?.restoreContext();
      return;
    }
    recoverGlobeContext();
  });

  window.addEventListener("popstate", (event) => {
    const wasPreparing = preparationNoticeTimer !== null;
    cancelPendingSearch();
    restoreFinderHistory(event.state);
    if (wasPreparing && !event.state?.[FINDER_HISTORY_KEY]) updateFilters();
    pendingSearchValue = state.query;
    searchInput.value = state.query;
    document.getElementById("clearSearch").hidden = !state.query;
  });

  if ("IntersectionObserver" in window) {
    const globeObserver = new IntersectionObserver(resumeGlobe, { rootMargin: "0px" });
    globeObserver.observe(document.querySelector(".globe-stage"));
  }
  window.addEventListener("pageshow", resumeGlobe);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pauseGlobe();
    else resumeGlobe();
  });

}

export async function startGlobe() {
  document.documentElement.dataset.globeStartup = "loading";
  try {
    const engine = await loadGlobeEngine(document.getElementById("globeCanvas"));
    if (!engine) {
      reportGlobeUnavailable();
      document.documentElement.dataset.globeStartup = "unavailable";
      return;
    }
    // Overlap the image transfer with the finder. A browser without WebGL
    // never makes this request.
    loadEarthImagery();
    // Let the already visible finder accept a first query before WebGL setup.
    await Promise.race([searchPreparation.ready, new Promise(resolve => setTimeout(resolve, 600))]);
    while (state.typing) await new Promise(resolve => setTimeout(resolve, 80));
    THREE = engine.THREE;
    ({ createGlobeSurface, createGlobePointLayer, replaceGlobePointResources, updateGlobePointLayer } = engine.points);
    globeRaycaster = new THREE.Raycaster();
    globePointerNdc = new THREE.Vector2();
    globeProjectionVector = new THREE.Vector3();
    globeInverseWorldMatrix = new THREE.Matrix4();
    if (!initThreeGlobe()) {
      document.documentElement.dataset.globeStartup = "unavailable";
      return;
    }
    loadLandGeometry();
    if (requestedResource && requestedResource === initialResource) {
      const resource = resources.find((item) => item.id === requestedResource);
      if (resource) focusGlobeOn(resource);
    }
    resumeGlobe();
    document.documentElement.dataset.globeStartup = "ready";
  } catch (error) {
    console.warn("Interactive map could not load; the text finder remains available.", error);
    reportGlobeUnavailable();
    document.documentElement.dataset.globeStartup = "unavailable";
  }
}

shell();
renderStatic();
updateFilters();
const searchPreparation = warmSearchIndex(resources);
// The local compiler runs in parallel, so slow networks never block input.
// These are public, release-bound terms. No search or location is sent.
const finderRelease = new URL(import.meta.url).searchParams.get("v");
if (/^[a-f0-9]{12}$/.test(finderRelease) && !navigator.connection?.saveData) {
  fetch("/data/finder-terms.json?v=" + finderRelease, { cache: "force-cache", credentials: "same-origin" })
    .then(response => response.ok ? response.json() : null)
    .then(payload => { if (!searchPreparation.prepared) primeFinderTerms(resources, payload, finderRelease); })
    .catch(() => {});
}
// Start bounded active slices after the finder can paint, so optional map work
// does not postpone essential text-search preparation until the first keypress.
requestAnimationFrame(() => searchPreparation.prioritize());
bindEvents();
writeFinderHistory();
// Bootstrap starts optional graphics after the enhanced finder has painted.
