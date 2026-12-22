export { createGlobeSurface } from "./globe-surface.js";
import { hasMapCoordinates } from "./utils/resource-location.js";
import * as THREE from "/vendor/three.module.js";

const RWN_POINT_COLORS = {
  direct: "#55fab3",
  locator: "#72dcff",
  network: "#a2d3ee"
};

const POINT_OVERLAY_STYLE_ID = "rwn-globe-point-overlay";

function installPointOverlayContract() {
  if (document.getElementById(POINT_OVERLAY_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = POINT_OVERLAY_STYLE_ID;
  style.textContent = `
.globe-stage.has-gpu-points .globe-pin > span{opacity:.001!important;background:transparent!important;box-shadow:none!important;transition:opacity 90ms ease,border-color 90ms ease,transform 90ms ease!important}
.globe-stage.has-gpu-points .globe-pin.globe-cluster > span{opacity:.001!important;border-color:transparent!important}
.globe-stage.has-gpu-points .globe-pin:not(.is-selected):is(:hover,:focus-visible)>span{opacity:.72!important;border:2px solid rgba(255,255,255,.92)!important;background:rgba(7,83,141,.14)!important;box-shadow:0 0 0 3px rgba(7,83,141,.22)!important}
.globe-stage.has-gpu-points .globe-pin.is-selected>span{opacity:1!important;border:2px solid #fff!important;background:rgba(33,138,61,.18)!important;box-shadow:0 0 0 4px rgba(33,138,61,.34)!important;transform:scale(1.08)!important}
.globe-stage.has-gpu-points .globe-pin>strong{max-width:min(15rem,42vw)!important;border:1px solid rgba(205,222,217,.24)!important;border-radius:6px!important;background:rgba(4,24,34,.94)!important;box-shadow:0 8px 22px rgba(0,0,0,.22)!important}
.globe-stage.has-gpu-points .globe-cluster>strong small{color:rgba(220,233,229,.72)!important}
@media(prefers-reduced-motion:reduce){.globe-stage.has-gpu-points .globe-pin>span{transition:none!important}}
`;
  document.head.append(style);
}

const VERTEX_SHADER = `
  attribute vec3 pointColor;
  attribute float pointScale;
  attribute float pointOpacity;
  attribute float pointKind;
  attribute float pointDensity;
  varying vec3 vPointColor;
  varying float vPointOpacity;
  varying float vPointKind;
  varying float vPointDensity;
  uniform float uPointSize;
  uniform float uPixelRatio;
  uniform float uZoom;

  void main() {
    vPointColor = pointColor;
    vPointOpacity = pointOpacity;
    vPointKind = pointKind;
    vPointDensity = pointDensity;

    vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewPosition;

    float group = smoothstep(0., 4., pointDensity - 1.);
    float scale = mix(.91, 1.08, smoothstep(1., 5., uZoom));
    gl_PointSize = uPixelRatio * uPointSize * pointScale * scale * (1. + group * .22);
    // Do not leak points on the far side into the atmosphere when rotating.
    vec3 normal = normalize(viewPosition.xyz - modelViewMatrix[3].xyz);
    if (dot(normal, -viewPosition.xyz) < .01) gl_Position = vec4(2., 2., 2., 1.);
  }
`;

const FRAGMENT_SHADER = `
  varying vec3 vPointColor;
  varying float vPointOpacity;
  varying float vPointKind;
  varying float vPointDensity;
  uniform float uOpacity;

  void main() {
    float r = 2. * length(gl_PointCoord - .5);
    float aa = max(.015, .62 * fwidth(r));
    if (r >= 1.) discard;
    float inner = 1. - smoothstep(.33 - aa, .33 + aa, r);
    float outline = 1. - smoothstep(.46 - aa, .46 + aa, r);
    float shadow = 1. - smoothstep(.61 - aa, .61 + aa, r);
    vec3 ink = vec3(.01, .115, .15);
    vec3 fill = vPointColor;
    bool isDirect = vPointKind < .5;
    bool isLocator = !isDirect && vPointKind < 1.5;
    bool isNetwork = vPointKind > 1.5;
    if (isLocator || isNetwork) {
      fill = mix(ink, vPointColor, smoothstep(.26 - aa, .26 + aa, r));
      if (isNetwork) fill = mix(fill, vPointColor, 1. - smoothstep(.04, .17, r));
    }
    vec3 stroke = isDirect ? vec3(.93, 1., .98) : vPointColor;
    vec3 color = mix(ink, mix(stroke, fill, inner), outline);
    float glow = .38 * (1. - smoothstep(.52, 1., r));
    color = mix(vPointColor, color, shadow);
    float alpha = mix(glow, .87, shadow) + .13 * outline;
    gl_FragColor = vec4(color, alpha * vPointOpacity * uOpacity);
  }
`;

function resourceVector(resource, radius = 1.0008) {
  const latitude = THREE.MathUtils.degToRad(Number(resource.lat));
  const longitude = THREE.MathUtils.degToRad(Number(resource.lng));
  const cosLat = Math.cos(latitude);
  return [radius * cosLat * Math.sin(longitude), radius * Math.sin(latitude), radius * cosLat * Math.cos(longitude)];
}

function resourcePointScale(resource) {
  if (resource.kind === "direct") return 1;
  if (resource.kind === "locator") return 0.98;
  return 0.90;
}

function resourcePointOpacity(resource) {
  if (resource.kind === "direct") return 1;
  if (resource.kind === "locator") return 0.92;
  return 0.78;
}

function resourcePointKind(resource) {
  if (resource.kind === "direct") return 0;
  if (resource.kind === "locator") return 1;
  return 2;
}

// Every GPU vertex is an actual catalog coordinate at every zoom. Screen-space
// grouping handles overlapping controls; it never moves or removes map points.
function locationEntries(resources) {
  return resources.filter(hasMapCoordinates).map((resource) => ({ resource, density: 1 }));
}

function buildGeometry(entries) {
  const positions = new Float32Array(entries.length * 3);
  const colors = new Float32Array(entries.length * 3);
  const scales = new Float32Array(entries.length);
  const opacities = new Float32Array(entries.length);
  const kinds = new Float32Array(entries.length);
  const densities = new Float32Array(entries.length);
  const palette = Object.fromEntries(Object.entries(RWN_POINT_COLORS).map(([kind, hex]) => [kind, new THREE.Color(hex).convertLinearToSRGB()]));

  entries.forEach(({ resource, density }, index) => {
    positions.set(resourceVector(resource), index * 3);
    const color = palette[resource.kind] || palette.network;
    colors[index * 3] = color.r;
    colors[index * 3 + 1] = color.g;
    colors[index * 3 + 2] = color.b;
    scales[index] = resourcePointScale(resource);
    opacities[index] = resourcePointOpacity(resource);
    kinds[index] = resourcePointKind(resource);
    densities[index] = density;
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("pointColor", new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute("pointScale", new THREE.BufferAttribute(scales, 1));
  geometry.setAttribute("pointOpacity", new THREE.BufferAttribute(opacities, 1));
  geometry.setAttribute("pointKind", new THREE.BufferAttribute(kinds, 1));
  geometry.setAttribute("pointDensity", new THREE.BufferAttribute(densities, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.01);
  const indices = entries.length > 65535 ? new Uint32Array(entries.length) : new Uint16Array(entries.length);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setDrawRange(0, 0);
  return geometry;
}

// One marker per selectable group. Each index references an original listing
// coordinate. Both the GPU and Three's raycaster respect this same draw range.
function showGroups(geometry, groups) {
  const index = geometry.index;
  const densities = geometry.attributes.pointDensity;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    index.array[i] = group.index;
    densities.array[group.index] = group.members.length;
  }
  index.needsUpdate = true;
  densities.needsUpdate = true;
  geometry.setDrawRange(0, groups.length);
}

export function createGlobePointLayer(resources, _categories, { pixelRatio = 1 } = {}) {
  installPointOverlayContract();
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uPointSize: { value: window.innerWidth <= 600 ? 16 : 19 },
      uPixelRatio: { value: Math.min(2, Math.max(.5, pixelRatio)) },
      uZoom: { value: 1 },
      uOpacity: { value: 0.98 }
    },
    transparent: true,
    // The vertex shader culls the back hemisphere. Depth testing a flat
    // sprite against a curved ocean otherwise slices each dot in half.
    depthTest: false,
    depthWrite: false,
    blending: THREE.NormalBlending
  });

  const entries = locationEntries(resources);
  const points = new THREE.Points(buildGeometry(entries), material);
  points.frustumCulled = false;
  points.renderOrder = 3;
  points.userData.allResources = resources;
  points.userData.resources = entries.map(({ resource }) => resource);
  points.userData.showGroups = groups => showGroups(points.geometry, groups);

  return points;
}

export function replaceGlobePointResources(points, resources, _categories) {
  if (!points) return;
  const previous = points.geometry;
  const entries = locationEntries(resources);
  points.geometry = buildGeometry(entries);
  points.userData.allResources = resources;
  points.userData.resources = entries.map(({ resource }) => resource);
  previous.dispose();
}

export function updateGlobePointLayer(points, { zoom = 1, pixelRatio = 1, opacity = 0.98 } = {}) {
  if (!points?.material?.uniforms) return;

  points.material.uniforms.uPointSize.value = window.innerWidth <= 600 ? 16 : 19;
  points.material.uniforms.uZoom.value = zoom;
  points.material.uniforms.uPixelRatio.value = Math.min(2, Math.max(.5, pixelRatio));
  points.material.uniforms.uOpacity.value = opacity;
}
