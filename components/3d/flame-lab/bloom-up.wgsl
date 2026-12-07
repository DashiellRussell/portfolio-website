// Bloom upsample: a 3x3 tent over the coarser level, added to this level's
// downsample, so every level contributes and the halo falls off smoothly.
struct Up {
  texel: vec2f,   // coarser level's texel size in uv
  out: vec2f,     // destination size, px
}

@group(0) @binding(0) var<uniform> up: Up;
@group(0) @binding(1) var coarse: texture_2d<f32>;
@group(0) @binding(2) var fine: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;

fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(coarse, linearSampler, uv, 0.0).rgb; }

@fragment
fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / up.out;
  let t = up.texel;
  var c = tap(uv) * 4.0;
  c += (tap(uv + vec2f(t.x, 0.0)) + tap(uv - vec2f(t.x, 0.0)) + tap(uv + vec2f(0.0, t.y)) + tap(uv - vec2f(0.0, t.y))) * 2.0;
  c += tap(uv + t) + tap(uv - t) + tap(uv + vec2f(t.x, -t.y)) + tap(uv + vec2f(-t.x, t.y));
  c /= 16.0;
  return vec4f(c + textureSampleLevel(fine, linearSampler, uv, 0.0).rgb, 1.0);
}
