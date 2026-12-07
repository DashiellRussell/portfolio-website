// Flipbook capture (see nozzle-gpu.ts): copies the projected glow of the
// current flow into one layer of the flipbook. Playback then costs one or two
// texture fetches per pixel instead of a ray integration per texel. Sampled,
// not loaded, so the flipbook keeps its size if the live projection changes
// resolution with the quality tier.

struct Cap {
  layer: u32,
}

@group(0) @binding(0) var<uniform> cap: Cap;
@group(0) @binding(1) var glow: texture_2d<f32>;
@group(0) @binding(2) var glowSampler: sampler;
@group(0) @binding(3) var flipOut: texture_storage_2d_array<rgba16float, write>;

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(flipOut);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  textureStore(flipOut, vec2i(id.xy), cap.layer, textureSampleLevel(glow, glowSampler, uv, 0.0));
}
