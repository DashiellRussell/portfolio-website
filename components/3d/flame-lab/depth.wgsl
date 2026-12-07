// Depth: the simulation is a planar slice, but a rocket plume is a round jet,
// so what the eye sees at each point is the emission summed along the line of
// sight through it. This treats each column of the slice as the cross-section
// of a jet around its axis (depth-axis.wgsl) and integrates along the ray at
// distance d from it: I(d) = 2 * integral of e(axis + sign(d) * sqrt(d^2 + z^2)) dz.
// (out to a depth Z: see below). So the core, seen through the most gas,
// glows brightest and the edges fade,
// as in the axisymmetric sim before it, but each side samples only its own
// half of the slice: the pointer still disturbs only the side it's on.
// Flicker of the turbulent plume rides on top, advected downstream.
struct Depth {
  size: vec2i,     // texels (emission and radiance alike)
  span: vec2f,     // their extent, domain units (x, full height)
  norm: f32,       // 1 / (2 * reference radius): an exit-sized core keeps its brightness
  time: f32,       // seconds
  flicker: f32,    // flicker depth, 0..1
  flowU: f32,      // how fast the flicker drifts downstream, domain units/s
  crisp: f32,      // share of the slice itself kept on top, so shock edges stay sharp
}

@group(0) @binding(0) var<uniform> depth: Depth;
@group(0) @binding(1) var emission: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var<storage, read> centre: array<vec2f>;   // (axis y, spread) per column
@group(0) @binding(4) var radiance: texture_storage_2d<rgba16float, write>;

// samples along each ray, and the axis's smoothing along x (texels each way)
const N: i32 = 32;
const K: i32 = 24;

// the line of sight at distance d from the axis c, through the half on side s,
// out to Z (past the plume's edge); j jitters the samples per texel, so the
// hot shell around an expansion doesn't come out as contour rings
fn sightline(x: f32, c: f32, d: f32, s: f32, Z: f32, j: f32) -> vec3f {
  let halfH = 0.5 * depth.span.y;
  var acc = vec3f(0.0);
  for (var i = 0; i < N; i++) {
    // z = Z a^2: samples bunch up where the ray passes closest to the axis
    let a = (f32(i) + j) / f32(N);
    let z = Z * a * a;
    let y = c + s * sqrt(d * d + z * z);
    if (abs(y) > halfH) { break; }
    let uv = vec2f(x / depth.span.x, y / depth.span.y + 0.5);
    acc += textureSampleLevel(emission, linearSampler, uv, 0.0).rgb * (2.0 * Z * a / f32(N));
  }
  return 2.0 * acc;
}

fn h3(q: vec3f) -> f32 {
  var p = fract(q * 0.3183099 + 0.1);
  p = p * 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

fn vnoise(x: vec3f) -> f32 {
  let i = floor(x);
  var f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(h3(i), h3(i + vec3f(1.0, 0.0, 0.0)), f.x),
        mix(h3(i + vec3f(0.0, 1.0, 0.0)), h3(i + vec3f(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(h3(i + vec3f(0.0, 0.0, 1.0)), h3(i + vec3f(1.0, 0.0, 1.0)), f.x),
        mix(h3(i + vec3f(0.0, 1.0, 1.0)), h3(i + vec3f(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let t = vec2i(id.xy);
  if (any(t >= depth.size)) { return; }
  let x = (f32(t.x) + 0.5) / f32(depth.size.x) * depth.span.x;
  let y = ((f32(t.y) + 0.5) / f32(depth.size.y) - 0.5) * depth.span.y;

  var cs = vec2f(0.0);
  var n = 0.0;
  for (var k = -K; k <= K; k++) {
    let i = t.x + k;
    if (i >= 0 && i < depth.size.x) {
      cs += centre[i];
      n += 1.0;
    }
  }
  cs /= n;
  let c = cs.x;
  // How deep the jet is: the core's whole chord, but no more. A blob off the
  // axis is an eddy, not a ring around the jet, so it shouldn't hang a curtain
  // of glow down to the axis: capping the depth at Z limits that smear to
  // about Z^2 / 2d at distance d from the axis.
  let Z = clamp(2.0 * cs.y + 0.04, 0.08, 0.16);
  // interleaved gradient noise: a fixed jitter per texel
  let j = fract(52.9829189 * fract(dot(vec2f(t), vec2f(0.06711056, 0.00583715))));

  // the two halves meet smoothly on the axis
  let d = y - c;
  let eps = 2.0 * depth.span.y / f32(depth.size.y);
  let up = smoothstep(-eps, eps, d);
  var col: vec3f;
  if (up > 0.999) {
    col = sightline(x, c, abs(d), 1.0, Z, j);
  } else if (up < 0.001) {
    col = sightline(x, c, abs(d), -1.0, Z, j);
  } else {
    col = mix(sightline(x, c, abs(d), -1.0, Z, j), sightline(x, c, abs(d), 1.0, Z, j), up);
  }
  col *= depth.norm;
  let slice = textureLoad(emission, t, 0).rgb;
  col = mix(col, slice, depth.crisp);

  // flicker (signed y, so the halves flicker independently)
  let on = depth.flicker * smoothstep(0.15, 0.8, x);
  if (on > 0.0) {
    let np = vec3f((x - depth.time * depth.flowU) * 14.0, y * 14.0, depth.time * 3.0);
    let fl = 0.65 * vnoise(np) + 0.35 * vnoise(np * 2.1 + 7.3);
    col *= max(1.0 + on * (fl - 0.5), 0.0);
  }
  textureStore(radiance, t, vec4f(col, 1.0));
}
