// Visual render (FS_VIS in the reference), now a lookup: the glow along every
// camera ray is already integrated in sim space (project.wgsl, or a baked
// flipbook frame of it), so each pixel maps itself to (x, |y|) on the axis
// plane and fetches it. Drawn at half resolution, then blurred and composited
// by display.wgsl.
//
// The flame's flicker is added here, per pixel, with the signed y: the two
// halves of the plume flicker independently rather than as mirror images,
// and the expensive projection stays free of anything time-dependent.
import { XE, ss, vnoise } from "./common.wgsl";

struct Vis {
  fit: vec3f,   // origin (px, GL convention: y up) and px per sim unit
  rot: f32,     // 1 = engine fires downward (portrait)
  span: vec2f,  // sim units the projection covers: x, |y|
  xv: f32,      // displayed length
  height: f32,  // this target's height in px, to flip into the GL convention
  time: f32,    // flicker clock (wall clock, scaled)
  turb: f32,    // flicker strength, 0..1
  blend: f32,   // 0 = live projection, 1 = flipbook
  flipT: f32,   // 0..1 between flipbook frames flipA and flipB
  flipA: u32,
  flipB: u32,
  // Near the loop's seam each frame fades into the frame that leads into the
  // loop's start (seamA, seamB, by seamWA, seamWB), so the last frame flows
  // into the first instead of jumping.
  seamA: u32,
  seamB: u32,
  seamWA: f32,
  seamWB: f32,
}

fn flipFrame(uv: vec2f, layer: u32, seam: u32, w: f32) -> vec3f {
  var c = textureSampleLevel(flip, glowSampler, uv, layer, 0.0).rgb;
  if (w > 0.0) { c = mix(c, textureSampleLevel(flip, glowSampler, uv, seam, 0.0).rgb, w); }
  return c;
}

@group(0) @binding(0) var<uniform> vis: Vis;
@group(0) @binding(1) var glowTex: texture_2d<f32>;
@group(0) @binding(2) var glowSampler: sampler;
@group(0) @binding(3) var flip: texture_2d_array<f32>;

@fragment
fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let fc = vec2f(pos.x, vis.height - pos.y);
  let d = (fc - vis.fit.xy) / vis.fit.z;
  var q = d;
  if (vis.rot > 0.5) { q = vec2f(-d.y, d.x); }
  let y = abs(q.y);
  if (q.x < 0.0 || q.x > vis.xv || y >= 0.5) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let uv = vec2f(q.x, y) / vis.span;
  // uniform branches: only the sources in use are fetched
  var col = vec3f(0.0);
  if (vis.blend < 1.0) {
    col = textureSampleLevel(glowTex, glowSampler, uv, 0.0).rgb;
  }
  if (vis.blend > 0.0) {
    // two neighbouring frames, so playback stays smooth on displays above 60 Hz
    let a = flipFrame(uv, vis.flipA, vis.seamA, vis.seamWA);
    let b = flipFrame(uv, vis.flipB, vis.seamB, vis.seamWB);
    col = mix(col, mix(a, b, vis.flipT), vis.blend);
  }
  // flicker of the turbulent plume, advected downstream
  let on = vis.turb * 0.6 * ss(XE, XE + 0.25, q.x);
  if (on > 0.0) {
    let np = vec3f(q.x * 16.0 - vis.time * 60.0, q.y * 16.0, vis.time * 3.0);
    let fl = 0.65 * vnoise(np) + 0.35 * vnoise(np * 2.1 + 7.3);
    col *= max(1.0 + on * (fl - 0.5), 0.0);
  }
  return vec4f(col, 1.0);
}
