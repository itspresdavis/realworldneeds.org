// All tile coordinates use Web Mercator, XYZ origin at the north-west corner.
// Keep service coordinates in WGS84 throughout. Only the imagery uses a grid.
export const GLOBAL_LAYER = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/{z}/{y}/{x}.jpg";
export const FRANCE_LAYER = "https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg";

const halfWorld = Math.PI * 6378137;
export function nationalMapTile({ x, y, z }, pixels = 256) {
  const size = 2 * halfWorld / 2 ** z;
  const bounds = [x * size - halfWorld, halfWorld - (y + 1) * size,
    (x + 1) * size - halfWorld, halfWorld - y * size];
  const bbox = bounds.map(value => value.toFixed(5)).join(",");
  return "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage" +
    `?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=${pixels},${pixels}&format=jpg&f=image`;
}

export function imageryDetail({ lat, lng }, country) {
  if ((country === "Puerto Rico" || country === "U.S. Virgin Islands")
    && lat > 17 && lat < 19 && lng > -68 && lng < -64) return "territories";
  if (country === "France" && lat >= 41 && lat <= 52 && lng >= -5.5 && lng <= 10) return "ign";
  if ((country === "United States" || country === "United States of America")
    && lat >= 24 && lat <= 50 && lng >= -125 && lng <= -66) return "naip";
  return null;
}

export function satelliteLink({ lat, lng }) {
  return `https://www.google.com/maps/@?api=1&map_action=map&center=${encodeURIComponent(lat + "," + lng)}&zoom=19&basemap=satellite`;
}
