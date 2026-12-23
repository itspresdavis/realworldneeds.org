// The rendered globe and the picking ray intersect the same unit sphere.
// A full-screen quad gives the sphere a smooth silhouette at every zoom without
// tessellation, a second atmosphere mesh, or a multisampled drawing buffer.
export function createGlobeSurface(THREE, earth, mask) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      earth: { value: earth },
      geography: mask,
      hasGeography: { value: Boolean(mask.value) },
      zoom: { value: 1 }
    },
    vertexShader: `
      varying vec3 ray;
      varying mat3 toLocal;
      varying float distanceToCenter;
      varying vec2 depthTerms;

      void main() {
        ray = vec3(position.x / projectionMatrix[0][0], position.y / projectionMatrix[1][1], -1.);
        toLocal = transpose(mat3(modelViewMatrix));
        distanceToCenter = -modelViewMatrix[3].z;
        depthTerms = vec2(projectionMatrix[2][2], projectionMatrix[3][2]);
        gl_Position = vec4(position.xy, 0., 1.);
      }`,
    fragmentShader: `
      uniform sampler2D earth;
      uniform sampler2D geography;
      uniform bool hasGeography;
      uniform float zoom;
      varying vec3 ray;
      varying mat3 toLocal;
      varying float distanceToCenter;
      varying vec2 depthTerms;

      const float PI = 3.14159265359;
      // Wrap longitude gradients across the antimeridian so the seam doesn't
      // wrongly select the coarsest mip level when the Pacific faces us.
      vec2 wrapGradient(vec2 g) {
        return vec2(g.x - floor(g.x + .5), g.y);
      }

      void main() {
        vec3 direction = normalize(ray);
        float radius = length(direction.xy) * distanceToCenter;
        float edge = max(.00005, fwidth(radius));
        if (radius > 1.095) discard;
        float mu = sqrt(max(0., 1. - radius * radius));
        float travel = -distanceToCenter * direction.z - mu;
        vec3 hit = travel * direction;
        vec3 normal = normalize(hit + vec3(0., 0., distanceToCenter));
        vec3 local = toLocal * normal;
        vec2 uv = vec2(atan(local.x, local.z) / (2. * PI), asin(clamp(local.y, -1., 1.)) / PI) + .5;
        vec2 dx = wrapGradient(dFdx(uv));
        vec2 dy = wrapGradient(dFdy(uv));

        // The source JPEG and the palette below are both display-referred.
        vec3 photo = textureGrad(earth, uv, dx, dy).rgb;
        vec2 coast = hasGeography ? textureGrad(geography, uv, dx, dy).rg : vec2(1., 0.);
        float sun = clamp(dot(normal, normalize(vec3(-.56, .72, .82))), 0., 1.);
        float land = smoothstep(.12, .82, coast.r + coast.g);
        vec3 water = mix(vec3(.008, .054, .135), vec3(.018, .163, .308), sun) + photo * .66;
        vec3 terrain = photo * (.8 + .35 * sun);
        vec3 color = mix(water, terrain, land);
        color = mix(color, vec3(.86, .95, 1.), coast.g * mix(.26, .49, smoothstep(1., 4., zoom)));

        // A fine latitude/longitude grid with a constant screen-space stroke.
        vec2 grid = uv * vec2(12.);
        vec2 line = abs(fract(grid + .5) - .5) / max(vec2(.00001), (abs(dx) + abs(dy)) * 12.);
        float rule = 1. - smoothstep(.12, .85, min(line.x, line.y));
        color += vec3(.024, .044, .05) * rule * mu * (1. - .75 * land);

        float light = .55 + .45 * sun;
        float rim = pow(1. - mu, 5.3);
        vec3 ice = vec3(.56, .79, 1.);
        color = mix(color, ice, rim * light);
        color += light * ( vec3(.03, .091, .185) * pow(1. - mu, 1.4));
        float altitude = max(0., radius - 1.);
        float haze = exp(-altitude * 68.) * (1. - smoothstep(.04, .095, altitude));
        vec3 halo = mix(vec3(.065, .30, .74), ice, exp(-altitude * 185.));
        float coverage = 1. - smoothstep(1. - edge * .55, 1. + edge * .55, radius);
        gl_FragColor = mix(vec4(halo * light, .83 * light) * haze, vec4(color, 1.), coverage);
        gl_FragDepth = radius > 1. ? 1. : .5 - .5 * (depthTerms.x + depthTerms.y / hit.z);
      }`
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}
