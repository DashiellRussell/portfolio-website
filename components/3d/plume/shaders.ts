/**
 * GLSL for the rocket card's plume (WebGL2). See `plume.ts` for the passes.
 *
 * World units are nozzle exit diameters: the exit plane at x = 0, the jet
 * along +x, y up the screen, z toward the camera (in portrait the screen axes
 * are swapped by the vertex shader, nothing else changes). The camera is a real
 * perspective one, so rays near the engine look a little up the nozzle.
 */

const HEAD = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
`

/** A triangle over the viewport; `vP` is the point of the z = 0 plane under the pixel. */
export const VERT = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 uView;   // world = uv (y up) * xy + zw, along the screen axes
uniform float uDown;  // 1: portrait, the jet fires down the screen
out vec2 vUv;
out vec2 vP;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  vec2 s = p * uView.xy + uView.zw;
  vP = uDown > 0.5 ? vec2(-s.y, s.x) : s;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

/** One slice of the tiling 3D noise: four independent fBm fields. */
export const NOISE = /* glsl */ `${HEAD}
uniform float uSlice;
in vec2 vUv;
out vec4 o;
vec3 grad(ivec3 c, int period, uint seed) {
  uvec3 v = uvec3(((c % period) + period) % period) + seed * uvec3(17u, 59u, 83u);
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v >> 8u) / float(1 << 23) - 1.0;
}
float perlin(vec3 p, int period, uint seed) {
  vec3 i = floor(p), f = p - i;
  ivec3 c = ivec3(i);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n[8];
  for (int k = 0; k < 8; k++) {
    ivec3 q = ivec3(k & 1, (k >> 1) & 1, k >> 2);
    n[k] = dot(grad(c + q, period, seed), f - vec3(q));
  }
  return mix(mix(mix(n[0], n[1], u.x), mix(n[2], n[3], u.x), u.y), mix(mix(n[4], n[5], u.x), mix(n[6], n[7], u.x), u.y), u.z);
}
float fbm(vec3 p, uint seed) {
  return perlin(p * 4.0, 4, seed) + 0.55 * perlin(p * 8.0, 8, seed + 7u) + 0.3 * perlin(p * 16.0, 16, seed + 13u);
}
void main() {
  vec3 p = vec3(vUv, uSlice);
  o = clamp(0.5 + 0.62 * vec4(fbm(p, 1u), fbm(p, 101u), fbm(p, 211u), fbm(p, 307u)), 0.0, 1.0);
}`

/**
 * The flame: a ray march through the baked jet.
 *
 * `uHistory` says, for every distance downstream, how the engine was running
 * and where it pointed when the gas now there left it (`burn.ts`). That picks
 * the baked state (so the shock cells form, stretch and shift as thrust
 * changes run down the jet) and the jet's centre line (so it bends).
 *
 * The bake holds the *mean* flow; the noise turns it into one instant of a
 * turbulent one, in the two ways real turbulence does:
 *   - eddies carry the whole profile in and out (the radius is displaced by a
 *     share of the local shear layer's width), and
 *   - inside the layer the exhaust fraction swings between pure gas and pure
 *     air (by sqrt(Z(1-Z)), the most a mixture can), so the flame breaks into
 *     sheets where the two meet at burning proportions.
 */
export const FLAME = /* glsl */ `${HEAD}
uniform sampler3D uField;
uniform sampler3D uNoise;
uniform sampler2D uHistory; // throttle, gas flow, centre line offset, its slope
uniform float uStretch[12]; // each baked state's shock cell length, relative
uniform vec3 uCam;        // camera x, distance, (unused)
uniform vec4 uPhase;      // how far each noise layer has convected (texture units, wrapped)
uniform vec4 uProbe;      // xy, strength, (unused): the pointer, an obstacle in the flow
uniform vec2 uStart;      // while lighting: how far the gas has got, how far out the shock cells have settled
uniform vec2 uSway;       // phase of the jet's own sway, its strength
uniform float uStreak;    // contrast of the streaks
uniform float uSteps;
uniform float uFrame;
uniform vec3 uSoot;       // colour of the thermal glow at 2200 K, times its strength
uniform vec3 uBand;       // molecular band emission of the burning layer
uniform vec3 uCore;       // band emission of the hot exhaust itself
uniform vec4 uFuel;       // afterburn temperature rise, soot opacity, density exponent, contrast
in vec2 vUv;
in vec2 vP;
out vec4 o;

const vec2 FIELD = vec2(15.0, 1.6);
const vec4 STRETCH = vec4(@STRETCH@);
const float REACH = @REACH@;

/** Light given off per unit length by gas at pressure P, temperature T, exhaust fraction z. */
vec3 emission(float P, float T, float z, float mixing, out float dens) {
  // afterburning: fuel-rich exhaust meets air, hottest near the burning proportion
  float burn = z * (1.0 - z) * 4.0;
  burn *= burn * mixing;
  float K = min(300.0 * T + uFuel.x * burn, 2650.0);
  dens = P / T * 6.5;
  // Wien's law at three wavelengths, relative to 2200 K
  vec3 glow = uSoot * exp(vec3(23600.0, 26200.0, 30900.0) * uFuel.w * (1.0 / 2200.0 - 1.0 / K));
  float heat = smoothstep(900.0, 2400.0, K);
  return (glow * z + uBand * burn * heat + uCore * z * heat * heat) * pow(dens, uFuel.z);
}

void main() {
  o = vec4(0.0, 0.0, 0.0, 1.0);
  vec2 p = vP;
  if (p.x < -0.4) return;
  vec4 h = texture(uHistory, vec2(max(p.x, 0.0) / REACH, 0.5));
  if (h.y < 0.004) return;
  float py = p.y - h.z;

  // the plume's widest reach here
  float rough = 1.0 - smoothstep(-0.4, 1.6, uStart.y - p.x); // not settled yet here
  float R = (0.6 + 0.105 * max(p.x, 0.0)) * (1.0 + 0.45 * rough);
  float zz = R * R - py * py;
  if (zz <= 0.0) return;
  float z1 = sqrt(zz), z0 = -z1;
  float k = (uCam.x - p.x) / uCam.y;
  // gas only exists downstream of the (tilted) exit plane: clip the ray there exactly
  float x0 = p.x + py * h.w;
  bool enters = k > 1e-4 && -x0 / k > z0;
  if (enters) z0 = -x0 / k;

  // the baked state here, and how far its shock cells are stretched
  float st = clamp(h.x, 0.0, 1.0) * 11.0;
  int si = min(int(st), 10);
  float stretch = 1.0 / mix(uStretch[si], uStretch[si + 1], st - float(si)) - 1.0;
  float sw = (st + 0.5) / 12.0;
  float gas = smoothstep(0.0, 0.7, h.y);
  float slim = 1.0 / mix(0.7, 1.0, h.y);

  vec3 col = vec3(0.0);
  float tr = 1.0;
  float dens;
  bool probe = uProbe.z > 0.003;

  if (z0 < z1) {
    float dz = (z1 - z0) / uSteps;
    // interleaved gradient noise, moved every frame: hides the step count
    float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * uFrame, vec2(0.06711056, 0.00583715))));
    for (float i = 0.0; i < uSteps; i++) {
      float z = z1 - (i + j) * dz; // front to back
      float x = x0 + k * z;
      vec3 q = vec3(x, p.y * (1.0 - z / uCam.y) - h.z - h.w * k * z, z);
      // the whole column sways, more the further it has gone
      float sway = uSway.y * x * smoothstep(0.0, 5.0, x);
      q.yz += sway * vec2(sin(x * 0.95 - uSway.x), 0.7 * cos(x * 0.8 - uSway.x * 0.83));
      float r = length(q.yz);

      // eddies lag at the edge of the jet, so their fronts lean back into chevrons
      float lx = x + 0.8 * r;
      vec3 a = texture(uNoise, vec3(lx * STRETCH.x - uPhase.x, q.yz * 0.23)).rgb - 0.5;
      vec4 b = texture(uNoise, vec3(lx * STRETCH.y - uPhase.y, q.yz * 0.55) + a.gbr * 0.12) - 0.5;
      // the finest wisps
      float g = texture(uNoise, vec3(lx * STRETCH.z - uPhase.z, q.yz * 1.5) + b.brg * 0.15).a - 0.5;
      // gas at full speed: what a shutter leaves of it is long streaks along the jet
      float v = texture(uNoise, vec3(x * STRETCH.w - uPhase.w, q.yz * 1.55 + a.rg * 0.12)).b - 0.5;

      // Eddies grow downstream, so the fine ones hand over to the large: the
      // far plume billows as one body instead of shredding.
      float far = smoothstep(2.0, 11.0, x);
      // a supersonic jet's edge is thin and hard at the nozzle and frays slowly
      float d = (0.012 + 0.034 * min(x, 12.0)) * (1.0 + 1.2 * rough) + 0.05 * rough;
      float rr = r + d * (0.9 * a.r + 1.0 * b.r + mix(0.9, 0.4, far) * g + 0.3 * v) * smoothstep(0.0, 0.15, r);
      float xx = x + (0.35 * a.g + 0.1 * b.b) * min(x * 0.25, 1.0);
      // The bake's jet burns out inside the frame; a full-size engine's runs far
      // past it. So the column spreads at a steady angle and ages ever slower
      // downstream, instead of tapering to a point.
      rr /= (1.0 + 0.052 * x) * (1.0 + 0.12 * rough);
      xx = xx < 4.0 ? xx : 4.0 + 6.0 * (1.0 - exp(-(xx - 4.0) / 6.0));
      xx += stretch * xx * exp(-xx / 7.0);
      vec3 f = texture(uField, vec3(xx / FIELD.x, abs(rr) * slim / FIELD.y, sw)).rgb;
      float P = f.x, T = f.y;
      // before the shock cells settle the jet is at the air's pressure, evenly hot
      float even = mix(P, 1.0, rough);
      T *= pow(even / P, 0.17);
      P = even;
      // the first gas out: a torn, blunt front
      float Z = f.z * gas * smoothstep(0.0, 1.4, uStart.x - x + 4.0 * a.r + 3.0 * b.r + 1.5 * g - 1.2 * r * r);

      // unmixedness
      float s = sqrt(max(Z * (1.0 - Z), 0.0));
      float zi = clamp(Z + s * (mix(1.7, 1.1, far) * b.g + 0.8 * a.b + mix(1.3, 0.35, far) * g + 0.5 * v) * min(0.35 + x * 0.25, 1.0), 0.0, 1.0);
      if (zi < 0.01) continue;
      T = max(T + (zi - f.z) * 5.0, 1.0);

      if (probe) {
        // a blunt body at the pointer: detached bow shock, compressed hot gas behind it, a wake
        vec3 e = vec3(p.x + k * z - uProbe.x, p.y * (1.0 - z / uCam.y) - uProbe.y, z);
        float rho = length(e.yz);
        float behind = e.x + 0.16 - 1.15 * (sqrt(rho * rho + 0.04) - 0.2);
        float str = uProbe.z * exp(-rho * 2.6) * smoothstep(0.1, 0.5, Z);
        float shock = smoothstep(0.0, 0.03, behind) * exp(-max(behind, 0.0) * 5.0);
        float wake = smoothstep(0.0, 0.2, e.x) * exp(-rho * rho / (0.012 + 0.02 * max(e.x, 0.0))) * exp(-max(e.x, 0.0) * 0.7) * uProbe.z;
        T *= 1.0 + 0.34 * str * shock;
        P *= 1.0 + 3.0 * str * shock;
        P *= 1.0 - 0.9 * wake;
      }

      vec3 e = emission(P, T, zi, smoothstep(0.0, 1.2, x), dens);
      col += tr * e * dz * exp((v - 0.06) * uStreak * min(0.35 + x * 0.35, 1.0) * mix(1.0, 0.55, far));
      tr *= exp(-uFuel.y * dens * zi * dz);
    }
  }

  // Up the nozzle: the same gas carries on inside the bell, as deep as the
  // ray runs before it meets the far wall, so the flame has no edge there.
  if (enters) {
    float w2 = 0.47 * 0.47 - py * py;
    float deep = w2 > 0.0 ? min(z0 + sqrt(w2), 2.0 * sqrt(w2)) : 0.0;
    if (deep > 0.0 && abs(z0) < 0.47) {
      vec3 f = texture(uField, vec3(0.002, length(vec2(py, z0)) * 0.9 / FIELD.y, sw)).rgb;
      col += tr * emission(f.x, f.y, gas, 0.0, dens) * deep * 1.15;
    }
  }
  o = vec4(col, tr);
}`

/** Blends the new frame over the last ones: a camera's shutter, and it averages the march's dither. */
export const SHUTTER = /* glsl */ `${HEAD}
uniform sampler2D uNew;
uniform sampler2D uOld;
uniform float uMix;
in vec2 vUv;
out vec4 o;
void main() {
  o = mix(texture(uOld, vUv), texture(uNew, vUv), uMix);
}`

/** Bloom, down the chain: 13 taps in five weighted boxes; the first level tames single hot pixels. */
export const DOWN = /* glsl */ `${HEAD}
uniform sampler2D uSrc;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 o;
void main() {
  vec2 t = uTexel;
  vec3 e = texture(uSrc, vUv).rgb;
  vec3 c = texture(uSrc, vUv + t * vec2(-1, -1)).rgb + texture(uSrc, vUv + t * vec2(1, -1)).rgb + texture(uSrc, vUv + t * vec2(-1, 1)).rgb + texture(uSrc, vUv + t).rgb;
  vec3 b = texture(uSrc, vUv + t * vec2(-2, 0)).rgb + texture(uSrc, vUv + t * vec2(2, 0)).rgb + texture(uSrc, vUv + t * vec2(0, -2)).rgb + texture(uSrc, vUv + t * vec2(0, 2)).rgb;
  vec3 a = texture(uSrc, vUv + t * vec2(-2, -2)).rgb + texture(uSrc, vUv + t * vec2(2, -2)).rgb + texture(uSrc, vUv + t * vec2(-2, 2)).rgb + texture(uSrc, vUv + t * 2.0).rgb;
  o = vec4(e * 0.125 + c * 0.125 + b * 0.0625 + a * 0.03125, 1.0);
}`

/** Bloom, back up: a 3x3 tent of the level below, added to this one. */
export const UP = /* glsl */ `${HEAD}
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uGain;
in vec2 vUv;
out vec4 o;
void main() {
  vec2 t = uTexel;
  vec3 c = texture(uSrc, vUv).rgb * 4.0;
  c += (texture(uSrc, vUv + t * vec2(-1, 0)).rgb + texture(uSrc, vUv + t * vec2(1, 0)).rgb + texture(uSrc, vUv + t * vec2(0, -1)).rgb + texture(uSrc, vUv + t * vec2(0, 1)).rgb) * 2.0;
  c += texture(uSrc, vUv + t * vec2(-1, -1)).rgb + texture(uSrc, vUv + t * vec2(1, -1)).rgb + texture(uSrc, vUv + t * vec2(-1, 1)).rgb + texture(uSrc, vUv + t).rgb;
  o = vec4(c / 16.0 * uGain, 1.0);
}`

/**
 * The engine, sphere-traced as solid hardware. It never moves, so it is drawn
 * once per layout into two textures (its own light, and the plume's light on
 * it) and only relit each frame; it can afford shadows, occlusion and 4x
 * supersampling.
 */
export const ENGINE = /* glsl */ `${HEAD}
uniform sampler3D uNoise;
uniform vec3 uCam;
uniform float uDown;
uniform float uFixed;     // 0: the engine, which swings on its gimbal; 1: the stand it hangs from
in vec2 vUv;
in vec2 vP;
layout(location = 0) out vec4 oBase;   // premultiplied radiance under the site's lights, coverage
layout(location = 1) out vec4 oPlume;  // premultiplied reflectance of the plume's light, share of hot interior

const float XT = -1.32;   // throat
const float XC = -1.68;   // chamber's downstream end
const float XI = -2.12;   // injector face
const float RT = 0.235;
const float RC = 0.36;

float sat(float x) { return clamp(x, 0.0, 1.0); }
float n3(vec3 p) { return texture(uNoise, p).r; }

float wall(float x) {
  if (x > XT) { float k = sat((x - XT) / -XT); return RT + (0.485 - RT) * mix(1.0 - (1.0 - k) * (1.0 - k), k, 0.22); }
  if (x > XC) return mix(RC, RT, smoothstep(XC, XT, x));
  return RC;
}
float torus(vec3 p, float x, float R, float r) { return length(vec2(length(p.yz) - R, p.x - x)) - r; }
float capsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 q = p - a, d = b - a;
  return length(q - d * sat(dot(q, d) / dot(d, d))) - r;
}
// a disc / cylinder about an axis parallel to x
float cylX(vec3 p, vec3 c, float h, float r, float round_) {
  vec2 d = abs(vec2(length(p.yz - c.yz), p.x - c.x)) - vec2(r, h) + round_;
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - round_;
}
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
// a quarter bend is close enough as a quadratic Bezier cut into capsules
float bend(vec3 p, vec3 a, vec3 b, vec3 c, float r) {
  float d = 1e5; vec3 o = a;
  for (int i = 1; i <= 6; i++) {
    float t = float(i) / 6.0;
    vec3 q = mix(mix(a, b, t), mix(b, c, t), t);
    d = min(d, capsule(p, o, q, r));
    o = q;
  }
  return d;
}

// materials: 1 bell, 2 steel, 3 dark castings, 4 copper-coloured chamber, 5 cold (LOX) steel, 6 bolts
vec2 pick(vec2 a, float d, float m) { return d < a.x ? vec2(d, m) : a; }

// the thrust structure: ring beam, struts, and the oxidiser line down through it
vec2 stand(vec3 p) {
  vec2 h = vec2(cylX(p, vec3(-3.02, 0, 0), 0.055, 0.98, 0.015), 3.0);
  h = pick(h, capsule(p, vec3(-3.0, 0.85, 0.2), vec3(-4.6, 0.4, 0.1), 0.05), 2.0);
  h = pick(h, capsule(p, vec3(-3.0, -0.05, 0.6), vec3(-4.6, 0.4, 0.1), 0.05), 2.0);
  h = pick(h, capsule(p, vec3(-3.0, -0.05, 0.6), vec3(-4.6, -0.5, 0.1), 0.05), 2.0);
  // the gimbal's post, down to the bearing the engine swings on
  h = pick(h, cylX(p, vec3(-2.86, 0, 0), 0.17, 0.1, 0.015), 2.0);
  h = pick(h, cylX(p, vec3(-2.93, 0, 0), 0.05, 0.2, 0.015), 3.0);
  return pick(h, capsule(p, vec3(-2.95, -0.74, 0.12), vec3(-4.8, -0.74, 0.12), 0.1), 5.0);
}

vec2 map(vec3 p) {
  if (uFixed > 0.5) return stand(p);
  float r = length(p.yz);
  float th = atan(p.y, p.z);
  // bell: a shell, open at the exit
  float w = wall(p.x);
  float t = p.x > XT ? mix(0.03, 0.014, sat((p.x - XT) / -XT)) : 0.045;
  float tubes = p.x > XT + 0.05 ? 0.0036 * cos(th * 84.0) : 0.0;
  float shell = abs(r - w - t) - t - tubes;
  shell = max(shell, max(p.x, XI - p.x));
  vec2 h = vec2(shell * 0.86, p.x > XT - 0.06 ? 1.0 : 4.0);
  // stiffening bands round the bell
  for (int i = 0; i < 4; i++) {
    float x = -0.2 - 0.235 * float(i);
    float b = max(abs(r - wall(x) - 0.035) - 0.02, abs(p.x - x) - 0.013) - 0.004;
    h = pick(h, b, 2.0);
  }
  // lip, and the coolant manifold just above it
  h = pick(h, torus(p, -0.012, 0.51, 0.018), 2.0);
  h = pick(h, torus(p, -0.09, 0.555, 0.042), 2.0);
  // throat collar and chamber flanges
  h = pick(h, torus(p, XT, RT + 0.085, 0.05), 2.0);
  h = pick(h, cylX(p, vec3(XC - 0.06, 0, 0), 0.022, RC + 0.125, 0.008), 2.0);
  h = pick(h, cylX(p, vec3(XI, 0, 0), 0.045, RC + 0.15, 0.01), 2.0);
  // bolt circles on both flanges
  {
    float a = 6.2831853 / 28.0;
    float s = th - a * round(th / a);
    vec3 q = vec3(p.x, r * cos(s), r * sin(s));
    h = pick(h, cylX(q, vec3(XI + 0.055, RC + 0.115, 0), 0.02, 0.016, 0.003), 6.0);
    h = pick(h, cylX(q, vec3(XC - 0.03, RC + 0.097, 0), 0.016, 0.013, 0.003), 6.0);
  }
  // injector dome, LOX inlet elbow above it, gimbal block
  float dome = length((p - vec3(XI - 0.02, 0, 0)) / vec3(0.3, 0.42, 0.42)) - 1.0;
  dome = max(dome * 0.3, p.x - XI);
  h = pick(h, dome, 5.0);
  h = pick(h, cylX(p, vec3(-2.52, 0, 0), 0.16, 0.13, 0.02), 2.0);
  h = pick(h, cylX(p, vec3(-2.7, 0, 0), 0.05, 0.3, 0.02), 3.0);

  // turbopump slung under the chamber: turbine, volute, inducer
  vec3 c = vec3(-1.82, -0.74, 0.12);
  float pump = cylX(p, c, 0.34, 0.135, 0.03);
  pump = smin(pump, cylX(p, c + vec3(0.2, 0, 0), 0.075, 0.2, 0.035), 0.05);
  h = pick(h, pump, 3.0);
  h = pick(h, length(vec2(length(p.yz - c.yz) - 0.19, p.x - c.x + 0.16)) - 0.062, 5.0);
  h = pick(h, cylX(p, c + vec3(0.02, 0, 0), 0.016, 0.185, 0.004), 2.0);
  h = pick(h, cylX(p, c + vec3(-0.34, 0, 0), 0.02, 0.18, 0.004), 2.0);
  // LOX: up from the stage, into the inducer; from the volute round into the dome
  h = pick(h, capsule(p, c + vec3(-0.34, 0, 0), vec3(-2.95, -0.74, 0.12), 0.1), 5.0);
  // bellows in that line, which is what lets the engine swing
  {
    vec3 q = p - vec3(-2.52, c.yz);
    float bx = q.x - 0.06 * clamp(round(q.x / 0.06), -3.0, 3.0);
    h = pick(h, length(vec2(length(q.yz) - 0.112, bx)) - 0.024, 2.0);
  }
  h = pick(h, bend(p, c + vec3(-0.16, 0.12, 0.14), vec3(-2.05, -0.3, 0.62), vec3(-2.3, -0.12, 0.3), 0.055), 5.0);
  // fuel: down the bell to the manifold at the lip, and the turbine's exhaust duct
  h = pick(h, bend(p, c + vec3(0.26, -0.1, 0.1), vec3(-1.1, -0.86, 0.2), vec3(-0.62, -0.62, 0.12), 0.036), 2.0);
  h = pick(h, bend(p, vec3(-0.62, -0.62, 0.12), vec3(-0.2, -0.45, 0.1), vec3(-0.09, -0.555, 0.06), 0.036), 2.0);
  h = pick(h, bend(p, c + vec3(0.3, 0.05, 0.0), vec3(-1.3, -0.72, 0.0), vec3(-1.36, -0.34, 0.05), 0.06), 3.0);
  // igniter and sensor lines over the top
  h = pick(h, bend(p, vec3(-2.2, 0.42, 0.1), vec3(-1.6, 0.62, 0.2), vec3(-1.34, 0.31, 0.12), 0.014), 2.0);
  h = pick(h, bend(p, vec3(-2.3, 0.32, 0.22), vec3(-1.5, 0.46, 0.5), vec3(-0.9, 0.43, 0.18), 0.011), 3.0);
  h = pick(h, cylX(p, vec3(-1.95, 0.5, 0.12), 0.11, 0.06, 0.015), 3.0);
  // gimbal actuators from the thrust structure to the chamber
  h = pick(h, capsule(p, vec3(-2.95, 0.66, 0.1), vec3(-2.3, 0.56, 0.1), 0.055), 3.0);
  h = pick(h, capsule(p, vec3(-2.4, 0.58, 0.1), vec3(-1.74, 0.47, 0.08), 0.03), 2.0);
  return h;
}

vec3 normalAt(vec3 p) {
  vec2 e = vec2(0.0012, -0.0012);
  return normalize(e.xyy * map(p + e.xyy).x + e.yyx * map(p + e.yyx).x + e.yxy * map(p + e.yxy).x + e.xxx * map(p + e.xxx).x);
}

// a dim yard at night: a cool overhead strip light, faint sky, black ground
vec3 siteLight(vec3 d, float rough) {
  float b = mix(0.06, 0.5, rough);
  float strip = smoothstep(b, 0.0, abs(d.z - 0.32)) * smoothstep(0.25 - b, 0.6, d.y);
  float rim = smoothstep(0.35 + b, 0.0, abs(d.y - 0.12)) * smoothstep(0.2, 0.95, -d.x) * 0.25;
  return vec3(0.010, 0.013, 0.020) * (1.0 + d.y) + vec3(0.62, 0.74, 0.95) * (strip * mix(1.0, 0.4, rough) + rim) * 1.7;
}
// the plume, as the engine sees it: a bright bar downstream, and its light off the pad below
float plumeLight(vec3 p, vec3 d, float rough) {
  float s = 0.0;
  float pw = mix(60.0, 3.0, sqrt(rough));
  for (int i = 0; i < 5; i++) {
    vec3 l = vec3(0.35 + 1.5 * float(i), 0.0, 0.0) - p;
    float q = dot(l, l);
    s += pow(max(dot(d, l) / sqrt(q), 0.0), pw) / (0.5 + 0.35 * q) * mix(2.4, 1.0, rough);
  }
  float ground = smoothstep(-0.05, -0.9, uDown > 0.5 ? -d.x * 0.6 - 0.2 : d.y) * (0.35 + 0.65 * sat(1.0 + p.x * 0.3));
  return s + 0.32 * ground;
}

void main() {
  oBase = vec4(0.0);
  oPlume = vec4(0.0);
  vec2 s = vP;
  float k = (uCam.x - s.x) / uCam.y;
  vec3 rd = normalize(vec3(-k, s.y / uCam.y, -1.0));
  vec3 ro = vec3(s.x + k * 1.6, s.y * (1.0 - 1.6 / uCam.y), 1.6);
  float t = 0.0;
  vec2 h = vec2(1.0, 0.0);
  bool hit = false;
  for (int i = 0; i < 130; i++) {
    h = map(ro + rd * t);
    if (h.x < 0.0007) { hit = true; break; }
    t += h.x * 0.8;
    if (t > 3.4) break;
  }
  if (!hit) return;
  vec3 p = ro + rd * t;
  vec3 n = normalAt(p);
  float r = length(p.yz);

  // up the nozzle: the hot gas column fills the view
  if (p.x > XT && p.x < 0.0 && h.y < 1.5 && dot(n.yz, p.yz) < 0.0) {
    // (the gas itself is drawn with the flame; this is the wall behind it, lit by it)
    oBase = vec4(0.0, 0.0, 0.0, 1.0);
    oPlume = vec4(vec3(0.012 + 0.05 * sat(-p.x)), 1.0);
    return;
  }

  vec3 base = vec3(0.55, 0.56, 0.58);
  float rough = 0.34, metal = 1.0;
  float grime = n3(p * vec3(0.9, 1.7, 1.7));
  float fine = n3(p * 4.1);
  if (h.y < 1.5) {
    // brazed nickel-alloy tubes, heat tinted from straw to blue-violet toward the lip
    float u = sat(1.0 + p.x / 1.3);
    base = mix(vec3(0.50, 0.42, 0.34), vec3(0.42, 0.31, 0.22), smoothstep(0.1, 0.55, u));
    base = mix(base, vec3(0.26, 0.24, 0.33), smoothstep(0.6, 1.0, u + 0.25 * (grime - 0.5)));
    rough = 0.36 + 0.2 * (fine - 0.5);
  } else if (h.y < 2.5) {
    base = vec3(0.56, 0.57, 0.59); rough = 0.26 + 0.25 * (grime - 0.35);
  } else if (h.y < 3.5) {
    base = vec3(0.17, 0.18, 0.2); rough = 0.5; metal = 0.6;
  } else if (h.y < 4.5) {
    base = vec3(0.62, 0.38, 0.25); rough = 0.38 + 0.2 * (grime - 0.5);
  } else if (h.y < 5.5) {
    base = vec3(0.6, 0.62, 0.65); rough = 0.3;
  } else { base = vec3(0.3, 0.3, 0.32); rough = 0.3; }
  base *= 0.72 + 0.56 * grime;

  // rime on everything the oxidiser runs through, creeping onto what it touches
  float cold = h.y > 4.5 && h.y < 5.5 ? 1.0 : (h.y > 2.5 && h.y < 3.5 ? 0.0 : 0.62 * smoothstep(-1.75, -2.15, p.x) * smoothstep(-2.75, -2.55, p.x));
  float rime = smoothstep(0.42, 0.62, cold * (0.42 + 0.62 * grime) + 0.12 * (fine - 0.5) + 0.05 * n.y);
  if (rime > 0.0) {
    vec3 g = vec3(n3(p * 5.0 + 0.3), n3(p * 5.0 + 0.6), n3(p * 5.0 + 0.9)) - 0.5;
    n = normalize(n + rime * 1.1 * g);
    base = mix(base, vec3(0.74, 0.8, 0.86), rime);
    metal *= 1.0 - rime;
    rough = mix(rough, 0.95, rime);
  }
  rough = clamp(rough, 0.12, 1.0);

  float ao = 1.0, sc = 1.0;
  for (int i = 1; i <= 5; i++) {
    float d = 0.028 * float(i);
    ao -= (d - map(p + n * d).x) * sc * 2.6;
    sc *= 0.72;
  }
  ao = sat(ao);
  // shadow of the strip light
  vec3 key = normalize(vec3(-0.15, 0.85, 0.45));
  float sh = 1.0, q = 0.03;
  for (int i = 0; i < 28; i++) {
    float d = map(p + n * 0.004 + key * q).x;
    sh = min(sh, 12.0 * d / q);
    q += clamp(d, 0.02, 0.14);
    if (sh < 0.01 || q > 1.8) break;
  }
  sh = 0.15 + 0.85 * sat(sh);

  vec3 v = -rd;
  vec3 rl = reflect(rd, n);
  float nv = sat(dot(n, v));
  vec3 f0 = mix(vec3(0.04), base, metal);
  vec3 fr = f0 + (max(vec3(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
  vec3 diff = base * (1.0 - metal);
  // what a reflection hits first: other hardware, or the open yard
  float occ = sat(0.25 + 8.0 * map(p + rl * 0.12).x) * ao;

  vec3 c = diff * ao * (vec3(0.012, 0.015, 0.022) * (1.2 + n.y) + vec3(0.62, 0.74, 0.95) * max(dot(n, key), 0.0) * sh);
  c += fr * siteLight(rl, rough) * occ * mix(1.0, sh, 0.5);
  float pd = plumeLight(p, n, 1.0) * ao;
  float ps = plumeLight(p, rl, rough) * occ;
  oBase = vec4(c, 1.0);
  oPlume = vec4(diff * pd + fr * ps, 0.0);
}`

/** Everything together, exposed and tone mapped like a camera would. */
export const FINAL = /* glsl */ `${HEAD}
uniform sampler2D uFlame;
uniform sampler2D uBloom;
uniform sampler2D uBase;
uniform sampler2D uPlume;
uniform sampler3D uNoise;
uniform sampler2D uBase2; // the stand
uniform sampler2D uPlume2;
uniform vec4 uRect;       // the engine textures' place, in world units along the screen: uv = (s - xy) * zw
uniform vec4 uRect2;      // the stand's (zw = 0: out of frame)
uniform vec4 uView;
uniform vec2 uGimbal;     // cos and sin of the engine's angle
uniform vec2 uFlameSize;
uniform vec3 uBg;         // display-referred page colour
uniform vec3 uLight;      // the plume's colour on the hardware, flicker included
uniform vec3 uThroat;     // radiance up the nozzle
uniform float uBloomAmt;
uniform float uExposure;
uniform float uTime;
uniform float uDown;
uniform float uFade;
uniform vec2 uShake;       // uv
in vec2 vUv;
in vec2 vP;
out vec4 o;

const float PIVOT = @PIVOT@;

vec2 place(vec2 w, vec4 rect) { return ((uDown > 0.5 ? vec2(w.y, -w.x) : w) - rect.xy) * rect.zw; }
bool inside(vec2 e) { return e.x > 0.0 && e.y > 0.0 && e.x < 1.0 && e.y < 1.0; }

// smooth cubic upsampling in four bilinear taps
vec4 cubic(sampler2D s, vec2 uv, vec2 size) {
  vec2 p = uv * size - 0.5, f = fract(p);
  p -= f;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 a = (p + 0.5 + w1 / g0 - 1.0) / size, b = (p + 0.5 + w3 / g1 + 1.0) / size;
  return (texture(s, a) * g0.x + texture(s, vec2(b.x, a.y)) * g1.x) * g0.y + (texture(s, vec2(a.x, b.y)) * g0.x + texture(s, b) * g1.x) * g1.y;
}
// ACES (Stephen Hill's fit): bright orange rolls off through yellow to white, as film does
vec3 aces(vec3 c) {
  c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
  vec3 a = c * (c + 0.0245786) - 0.000090537, b = c * (0.983729 * c + 0.4329510) + 0.238081;
  return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * (a / b), 0.0, 1.0);
}
vec3 srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

/** Cold oxygen boil-off: rolls off the frosted hardware, sinks, and is drawn in by the jet. */
float vapour(vec2 p, out float lit) {
  float fall = uDown > 0.5 ? p.x + 2.3 : -p.y;      // along gravity
  float side = uDown > 0.5 ? p.y : p.x + 2.0;       // across it
  lit = exp(-max(-p.x, 0.0) * 0.55);
  float env = uDown > 0.5
    ? smoothstep(-0.7, 0.4, fall) * exp(-max(fall, 0.0) * 0.75) * smoothstep(1.7, 0.7, abs(side))
    : smoothstep(-0.35, 0.9, fall) * exp(-max(fall - 0.8, 0.0) * 0.8) * smoothstep(1.75, 0.2, abs(side));
  if (env < 0.004) return 0.0;
  vec2 q = vec2(side - 0.12 * fall * fall * 0.3, fall);
  float w = texture(uNoise, vec3(q * 0.16 + vec2(0.0, -uTime * 0.045), uTime * 0.021)).g - 0.5;
  float n = texture(uNoise, vec3(q * vec2(0.34, 0.24) + w * 0.35 + vec2(0.0, -uTime * 0.085), uTime * 0.03 + 0.4)).r;
  return env * smoothstep(0.4, 0.86, n + 0.35 * w);
}

void main() {
  // the whole shot shakes with the engine
  vec2 uv = vUv + uShake.xy;
  vec4 flame = cubic(uFlame, uv, uFlameSize);
  vec3 c = vec3(0.0);
  vec2 w = vP + (uDown > 0.5 ? vec2(-uShake.y * uView.y, uShake.x * uView.x) : uShake.xy * uView.xy);
  if (uRect2.z > 0.0) {
    vec2 e = place(w, uRect2);
    if (inside(e)) c = texture(uBase2, e).rgb + texture(uPlume2, e).rgb * uLight;
  }
  // the engine, turned back to the angle it was drawn at
  vec2 g = w + vec2(PIVOT, 0.0);
  g = vec2(uGimbal.x * g.x + uGimbal.y * g.y, uGimbal.x * g.y - uGimbal.y * g.x) - vec2(PIVOT, 0.0);
  vec2 e = place(g, uRect);
  if (inside(e)) {
    vec4 b = texture(uBase, e), l = texture(uPlume, e);
    // the bell's inner wall glows with the gas's own colour, not the plume's light
    c = c * (1.0 - b.a) + b.rgb + l.rgb * mix(uLight, uThroat, l.a);
  }
  float lit;
  float v = vapour(vP, lit);
  if (v > 0.0) c = mix(c, vec3(0.055, 0.068, 0.09) + uLight * (0.02 + 0.1 * lit), min(v * 0.62, 0.8));
  c = c * flame.a + flame.rgb;
  c += texture(uBloom, uv).rgb * uBloomAmt;
  vec3 d = srgb(aces(c * uExposure));
  // over the page's own near-black, not on top of it
  d = 1.0 - (1.0 - d * uFade) * (1.0 - uBg);
  // a touch of noise below one display step: no banding in the glow
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  o = vec4(d + (n - 0.5) / 255.0, 1.0);
}`
