// Depth: the simulation is a planar slice, but a rocket plume is a round jet,
// whose core is seen through the most gas and whose edges through the least.
// Each texel keeps its own emission, scaled by a smooth round-jet profile
// about the plume's axis (depth-axis.wgsl): about the chord a line of sight
// cuts through a jet of that spread, so the core glows brightest and the edges
// fade. Only a multiplier, so it can't seam or smear: a texel never takes
// light from anywhere else (an earlier version integrated each half of the
// slice along the line of sight, which hung curtains below off-axis eddies and
// left a hard line down the middle wherever the halves differed), and the
// pointer still disturbs only its own side. Flicker of the turbulent plume
// rides on top, advected downstream.
struct Depth {
  size: vec2i,     // texels (emission and radiance alike)
  span: vec2f,     // their extent, domain units (x, full height)
  core: f32,       // brightness on the axis
  rim: f32,        // brightness at and beyond the jet's edge
  time: f32,       // seconds
  flicker: f32,    // flicker depth, 0..1
  flowU: f32,      // how fast the flicker drifts downstream, domain units/s
  peak: f32,       // soft limit on brightness (luminance), so a far hotter spot stays white-hot without a giant bloom halo
}

@group(0) @binding(0) var<uniform> depth: Depth;
@group(0) @binding(1) var emission: texture_2d<f32>;
@group(0) @binding(2) var<storage, read> centre: array<vec2f>;   // (axis y, spread) per column
@group(0) @binding(3) var radiance: texture_storage_2d<rgba16float, write>;

// the axis's smoothing along x (texels each way), so the profile can't make
// stripes where the axis estimate jumps from column to column
const K: i32 = 24;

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

  // the axis and spread, smoothed along x with a triangle filter
  var cs = vec2f(0.0);
  var n = 0.0;
  for (var k = -K; k <= K; k++) {
    let i = t.x + k;
    if (i >= 0 && i < depth.size.x) {
      let wk = f32(K + 1 - abs(k));
      cs += centre[i] * wk;
      n += wk;
    }
  }
  cs /= n;

  // chord of a round jet of radius R at distance d from its axis, 0..1
  let R = 2.0 * cs.y + 0.04;
  let q = clamp((y - cs.x) / R, -1.0, 1.0);
  let chord = sqrt(1.0 - q * q);
  var col = textureLoad(emission, t, 0).rgb * mix(depth.rim, depth.core, chord);

  // flicker (signed y, so the halves flicker independently)
  let on = depth.flicker * smoothstep(0.15, 0.8, x);
  if (on > 0.0) {
    let np = vec3f((x - depth.time * depth.flowU) * 14.0, y * 14.0, depth.time * 3.0);
    let fl = 0.65 * vnoise(np) + 0.35 * vnoise(np * 2.1 + 7.3);
    col *= max(1.0 + on * (fl - 0.5), 0.0);
  }
  // soft highlight limit: brightness well past white compresses toward peak
  // (only above a knee at a quarter of it, so ordinary flame is untouched)
  let lum = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  let knee = 0.25 * depth.peak;
  if (lum > knee) {
    let over = lum - knee;
    col *= (knee + over / (1.0 + over / (depth.peak - knee))) / lum;
  }
  textureStore(radiance, t, vec4f(col, 1.0));
}
