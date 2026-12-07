// Bloom downsample (Jimenez, "Next generation post processing in Call of Duty:
// Advanced Warfare"): 13 taps, and on the first step a Karis average (taps
// weighted by 1 / (1 + luma)) so single bright texels don't flicker.
struct Down {
  texel: vec2f,   // source texel size in uv
  out: vec2f,     // destination size, px
  karis: f32,
}

@group(0) @binding(0) var<uniform> down: Down;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;

fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(src, linearSampler, uv, 0.0).rgb; }
fn kw(c: vec3f) -> f32 { return 1.0 / (1.0 + dot(c, vec3f(0.2126, 0.7152, 0.0722))); }

@fragment
fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / down.out;
  let t = down.texel;
  let a = tap(uv + t * vec2f(-2.0, -2.0));
  let b = tap(uv + t * vec2f(0.0, -2.0));
  let c = tap(uv + t * vec2f(2.0, -2.0));
  let d = tap(uv + t * vec2f(-2.0, 0.0));
  let e = tap(uv);
  let f = tap(uv + t * vec2f(2.0, 0.0));
  let g = tap(uv + t * vec2f(-2.0, 2.0));
  let h = tap(uv + t * vec2f(0.0, 2.0));
  let i = tap(uv + t * vec2f(2.0, 2.0));
  let j = tap(uv + t * vec2f(-1.0, -1.0));
  let k = tap(uv + t * vec2f(1.0, -1.0));
  let l = tap(uv + t * vec2f(-1.0, 1.0));
  let m = tap(uv + t * vec2f(1.0, 1.0));
  // five overlapping 2x2 groups: the centre one counts half
  let g0 = (j + k + l + m) * 0.25;
  let g1 = (a + b + d + e) * 0.25;
  let g2 = (b + c + e + f) * 0.25;
  let g3 = (d + e + g + h) * 0.25;
  let g4 = (e + f + h + i) * 0.25;
  var w = vec4f(0.125);
  var w0 = 0.5;
  if (down.karis > 0.5) {
    w0 *= kw(g0);
    w = w * vec4f(kw(g1), kw(g2), kw(g3), kw(g4));
  }
  let col = (g0 * w0 + g1 * w.x + g2 * w.y + g3 * w.z + g4 * w.w) / (w0 + w.x + w.y + w.z + w.w);
  return vec4f(col, 1.0);
}
