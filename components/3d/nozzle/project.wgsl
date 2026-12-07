// Glow projection, done once per texel of the flow rather than once per pixel.
//
// The plume is axisymmetric, so the glow seen along a camera ray depends only
// on where the ray crosses the axis plane: (x, |y|) in sim units. That is the
// Abel projection of the emitter, so this kernel integrates it on a fixed grid
// in sim space, one half only (the other is its mirror image). visual.wgsl then
// stretches the result over the screen with one bilinear fetch per pixel.
//
// Cost does not grow with the canvas: about 38k texels x 24 samples. The
// integrand is the reference's FS_VIS (density x thermal spectrum, optically
// thin, with the same wall occlusion). The flame's flicker is not in here: it
// is screen-space noise added by visual.wgsl, so this result depends on the
// gas alone. That is what lets the flipbook store it (flip-store.wgsl) and
// skip this pass entirely while the loop plays, and lets the two halves of
// the plume flicker independently instead of mirroring each other.
import { XE, XC0, WALL, nozR, ss } from "./common.wgsl";

struct Proj {
  size: vec2f,  // output texels
  span: vec2f,  // sim units covered: x in [0, span.x], |y| in [0, span.y]
  ext: vec2f,   // simulated extent (x, r)
  band: vec3f,
  soot: f32,
  bandK: f32,
  tK: f32,
}

@group(0) @binding(0) var<uniform> proj: Proj;
@group(0) @binding(1) var fields: texture_2d<f32>;
@group(0) @binding(2) var fieldSampler: sampler;
@group(0) @binding(3) var glowOut: texture_storage_2d<rgba16float, write>;

// Ray samples: 24 is the reference's `lite` count (High). Low sets 12.
override SAMPLES: i32 = 24;

// Planck radiance (Wien limit) sampled at 620/540/460 nm, normalised to red at 3000 K
fn thermal(K: f32) -> vec3f {
  let L = vec3f(0.62, 0.54, 0.46);
  return pow(L, vec3f(-5.0)) * exp(-1.4388e4 / (L * K)) / 4.77e-3;
}

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2f(id.xy);
  if (px.x >= proj.size.x || px.y >= proj.size.y) { return; }
  let q = (px + 0.5) / proj.size * proj.span;
  let x = q.x;
  let y = q.y;
  let RV = 0.5;
  let zr = sqrt(max(RV * RV - y * y, 0.0));
  let dz = zr / f32(SAMPLES);
  let wallR = nozR(max(x, XC0)) + WALL;
  var col = vec3f(0.0);
  for (var i = 0; i < SAMPLES; i++) {
    let z = (f32(i) + 0.5) * dz;
    let r = sqrt(y * y + z * z);
    // (T/T_amb, log10 p/p_amb) at (x, r)
    let D = textureSampleLevel(fields, fieldSampler, vec2f(x / proj.ext.x, r / proj.ext.y), 0.0).yz;
    let T = D.x;
    if (T < 1.15) { continue; }
    if (x < XE && r < wallR) { continue; } // hidden behind the engine wall
    let rho = pow(10.0, D.y) / T;
    let soot = thermal(T * proj.tK) * proj.soot;
    let band = proj.band * proj.bandK * (0.15 * ss(1.3, 2.2, T) + ss(2.2, 3.6, T));
    col += rho * ss(1.15, 1.6, T) * (soot + band) * dz;
  }
  textureStore(glowOut, vec2i(id.xy), vec4f(col * 2.0, 1.0));
}
