import * as L from "/vendor/leaflet-1.9.4.js";
import { clusterProjectedEntries } from "./utils/globe-clustering.js";
import { GLOBAL_LAYER, FRANCE_LAYER, nationalMapTile, imageryDetail, satelliteLink } from "./utils/imagery.js";

const imageryCredit = '<a href="https://cloudless.eox.at" target="_blank" rel="noopener noreferrer">EOxCloudless https://cloudless.eox.at</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2025) · <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-NC-SA 4.0</a>';
const credits = {
  naip: '<a href="https://www.usgs.gov/the-national-map-data-delivery" target="_blank" rel="noopener noreferrer">USDA / USGS The National Map · NAIP</a>',
  ign: '<a href="https://cartes.gouv.fr/rechercher-une-donnee/dataset/IGNF_BD-ORTHO" target="_blank" rel="noopener noreferrer">© IGN · BD ORTHO®</a>',
  territories: 'USGS The National Map · Orthoimagery'
};
const NationalMapLayer = L.TileLayer.extend({
  // A 512 px image covers four ordinary tiles, cutting request overhead.
  getTileUrl({ x, y, z }) { return nationalMapTile({ x, y, z: z - 1 }, 512); }
});
const layerOptions = {
  referrerPolicy: "no-referrer", crossOrigin: "anonymous", updateWhenIdle: true,
  keepBuffer: 1, noWrap: true, updateWhenZooming: false
};

function detailLayer(source) {
  const options = { ...layerOptions, minZoom: 15, maxZoom: 20 };
  if (source === "naip") return new NationalMapLayer("", { ...options, tileSize: 512, minZoom: 17, maxNativeZoom: 18 });
  if (source === "territories") {
    return L.tileLayer("https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}", {
      ...options, maxNativeZoom: 16
    });
  }
  return L.tileLayer(FRANCE_LAYER, { ...options, maxNativeZoom: 19 });
}

let sheet;
function loadStyles() {
  if (sheet) return sheet;
  sheet = new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/vendor/leaflet-1.9.4.css";
    link.onload = resolve;
    link.onerror = () => { sheet = null; link.remove(); reject(new Error("Map styles unavailable")); };
    document.head.append(link);
  });
  return sheet;
}

// Keep the global layer underneath as a fallback for gaps in national mosaics.
// No imagery requests are made before an explicit map action.
export async function showSatellite({ center, selected, sites, zoom, countryAt, onSelect }) {
  await loadStyles();
  const es = document.documentElement.lang === "es";
  const tr = (en, translated) => es ? translated : en;
  const title = tr("Satellite view", "Vista satelital");
  const dialog = document.createElement("dialog");
  dialog.className = "satellite";
  dialog.setAttribute("aria-label", title);
  dialog.innerHTML = `
    <header>
      <button type="button" data-return autofocus><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7"/></svg>${tr("Globe", "Globo")}</button>
      <strong>${title}</strong>
      <button type="button" data-center>${tr("Recenter", "Centrar")}</button>
    </header>
    <div class="satellite__viewport">
      <div class="satellite__map" role="region" aria-label="${title}" tabindex="0"></div>
      <div class="satellite__status" role="status" hidden></div>
      <section class="satellite__selection" hidden>
        <div data-place></div>
        <button type="button" data-close aria-label="${tr("Close selection", "Cerrar selección")}">×</button>
      </section>
    </div>
    <div class="satellite__base">
      <div><span data-coordinates></span><a data-external rel="noopener noreferrer" target="_blank">${tr("Closer view in Google Maps", "Acercar en Google Maps")}</a></div>
      <small><span data-credit></span> ${imageryCredit} · <a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a></small>
    </div>`;
  const get = selector => dialog.querySelector(selector);
  const viewport = get(".satellite__map");
  const place = get("[data-place]");
  const panel = get(".satellite__selection");
  const status = get(".satellite__status");
  document.body.append(dialog);
  dialog.showModal();
  const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const map = L.map(viewport, {
    zoomControl: false, attributionControl: false, minZoom: 2, maxZoom: 20,
    worldCopyJump: false, maxBounds: [[-85.05, -180], [85.05, 180]], maxBoundsViscosity: 1,
    zoomAnimation: motion, fadeAnimation: motion, inertia: motion, keyboardPanDelta: 90
  });
  const markers = L.layerGroup().addTo(map);
  const resize = new ResizeObserver(() => {
    // Leaflet discards the precise WGS84 center on invalidateSize, even for
    // the initial observer notification. Avoid magnifying a rounded pixel.
    const size = map.getSize();
    if (size.x !== viewport.clientWidth || size.y !== viewport.clientHeight) {
      map.invalidateSize({ animate: false, debounceMoveend: true });
    }
  });
  resize.observe(viewport);
  let active = selected;
  let source = null;
  let detail = null;
  let overview = null;
  let disposed = false;
  let loadingTimer;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(loadingTimer);
    resize.disconnect();
    map.remove();
    dialog.remove();
  };
  dialog.addEventListener("close", dispose, { once: true });
  get("[data-return]").onclick = () => dialog.close();
  get("[data-center]").onclick = () => {
    const target = active || center;
    const limit = zoomLimit(detailAt(target));
    map.setMaxZoom(limit);
    map.setView(target, active ? (limit > 16 ? 18 : 14) : Math.min(zoom, limit));
  };
  const dismiss = () => {
    active = null;
    panel.hidden = true;
    viewport.focus({ preventScroll: true });
    updatePosition();
    plot();
  };
  get("[data-close]").onclick = dismiss;
  dialog.addEventListener("cancel", event => {
    if (!panel.hidden) { event.preventDefault(); dismiss(); }
  });
  const tell = message => {
    status.hidden = !message;
    status.textContent = message;
  };
  function watch(layer) {
    layer.on("loading", () => {
      layer.failed = false;
      clearTimeout(loadingTimer);
      loadingTimer = setTimeout(() => {
        if (disposed || !map.hasLayer(layer) || !layer.isLoading()) return;
        tell(tr("Loading imagery…", "Cargando imágenes…"));
      }, 900);
    });
    layer.on("tileerror", () => { layer.failed = true; });
    layer.on("load", () => {
      if (disposed || !map.hasLayer(layer) || (detail && layer !== detail)) return;
      clearTimeout(loadingTimer);
      tell(layer.failed
        ? tr("Some imagery is unavailable. Try Google Maps below.", "Faltan imágenes. Prueba Google Maps abajo.")
        : "");
    });
    return layer;
  }

  function detailAt(point) {
    // Near a published site use the source country, including small islands and
    // shorelines that may be missing from the low-resolution globe outline.
    const near = active && L.latLng(point).distanceTo(active) < 2500;
    return imageryDetail(point, near ? active.country : countryAt(point));
  }
  function zoomLimit(layer) {
    return layer === "territories" ? 18 : layer ? 20 : 16;
  }
  function updatePosition() {
    const target = active || map.getCenter();
    get("[data-external]").href = satelliteLink(target);
    get("[data-coordinates]").textContent = `${target.lat.toFixed(5)}, ${target.lng.toFixed(5)}`;
  }
  function refresh() {
    const here = map.getCenter();
    const available = detailAt(here);
    const next = map.getZoom() >= 15 && available;
    if (next !== source) {
      if (detail) detail.remove();
      if (overview) overview.remove();
      overview = next === "naip" ? detailLayer("territories").addTo(map) : null;
      source = next;
      detail = source ? watch(detailLayer(source)).addTo(map) : null;
      get("[data-credit]").innerHTML = source ? credits[source] + " ·" : "";
      tell("");
    }
    // Do not suggest building-level imagery where only Sentinel is available.
    const limit = zoomLimit(available);
    if (map.getMaxZoom() !== limit) map.setMaxZoom(limit);
    updatePosition();
    plot();
  }
  function select(site) {
    active = site;
    place.replaceChildren();
    const label = document.createElement("strong");
    label.textContent = site.name;
    const address = document.createElement("span");
    address.textContent = site.address;
    const details = document.createElement("button");
    details.type = "button";
    details.textContent = tr("Service details", "Detalles del servicio") + " →";
    details.onclick = () => {
      dialog.close();
      onSelect(site);
    };
    place.append(label, address, details);
    panel.hidden = false;
    updatePosition();
  }
  function openGroup(group) {
    const first = group.members[0];
    if (group.members.length === 1) {
      select(first);
      const limit = zoomLimit(detailAt(first));
      map.setMaxZoom(limit);
      map.setView(first, Math.max(map.getZoom(), limit > 16 ? 18 : 14));
      plot();
      return;
    }
    const bounds = L.latLngBounds(group.members.map(site => [site.lat, site.lng]));
    const next = Math.min(map.getMaxZoom(), map.getBoundsZoom(bounds, false, [90, 120]), map.getZoom() + 5);
    if (next > map.getZoom()) {
      active = null;
      panel.hidden = true;
      map.setView(bounds.getCenter(), next);
      return;
    }
    // Co-located services keep the same coordinate. Never jitter a pin to
    // separate providers or silently pick one of several at the same address.
    active = null;
    place.replaceChildren();
    for (const site of group.members) {
      const choice = document.createElement("button");
      choice.type = "button";
      choice.textContent = site.name;
      choice.onclick = () => openGroup({ members: [site] });
      place.append(choice);
    }
    panel.hidden = false;
    updatePosition();
    place.firstChild?.focus({ preventScroll: true });
  }

  function plot() {
    const focusOnPin = document.activeElement?.classList.contains("satellite-pin");
    markers.clearLayers();
    const bounds = map.getBounds();
    const visible = [];
    for (const site of sites) {
      if (site.lat < bounds.getSouth() || site.lat > bounds.getNorth()
        || site.lng < bounds.getWest() || site.lng > bounds.getEast()) continue;
      visible.push({ resource: site, point: map.latLngToContainerPoint(site) });
    }
    // Keep the pin for a selection exactly at the published point. Nearby
    // services share its button until another zoom step separates them.
    const index = active ? visible.findIndex(entry => entry.resource === active) : -1;
    if (index > 0) [visible[0], visible[index]] = [visible[index], visible[0]];
    for (const group of clusterProjectedEntries(visible, 53, null, index < 0)) {
      const site = group.members[0];
      const count = group.members.length;
      const chosen = site === active;
      const label = count === 1 ? site.name : `${count} ${tr("service locations", "lugares de atención")}`;
      const marker = L.marker([site.lat, site.lng], {
        keyboard: true, riseOnHover: true, zIndexOffset: chosen ? 500 : 0,
        icon: L.divIcon({
          className: "satellite-pin" + (chosen ? " is-current" : ""),
          html: count > 1 ? `<b>${count}</b>` : "<i></i>", iconSize: [42, 42]
        })
      }).addTo(markers);
      marker.getElement().setAttribute("aria-label", label);
      marker.getElement().addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openGroup(group); }
      });
      marker.on("click", () => openGroup(group));
    }
    if (focusOnPin) viewport.focus({ preventScroll: true });
  }

  try {
    const limit = detailAt(center) ? 20 : 14;
    map.setView(center, Math.min(zoom, limit));
    L.control.zoom({
      position: "topright", zoomInTitle: tr("Zoom in", "Acercar"), zoomOutTitle: tr("Zoom out", "Alejar")
    }).addTo(map);
    L.control.scale({ imperial: false, maxWidth: 105 }).addTo(map);
    watch(L.tileLayer(GLOBAL_LAYER, { ...layerOptions, maxNativeZoom: 14, maxZoom: 20 })).addTo(map);
    if (selected) select(selected);
    map.on("moveend", refresh);
    refresh();
  } catch (error) {
    dialog.close();
    dispose();
    throw error;
  }
}
