// The flame in screen space (linear HDR): the sim-space radiance stretched over
// the card, and the engine's bell nozzle, lit by its own plume.
struct Scene {
  origin: vec2f,   // px of the nozzle exit's centre (y down, as fragment coords)
  scale: f32,      // px per domain unit
  jetR: f32,       // exit radius
  span: vec2f,     // the radiance texture's extent in domain units (x, full height)
  glow: vec3f,     // the plume's light on the nozzle (average near the exit)
}

@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var radiance: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;

// the bell: throat at x = -0.36, exit at x = 0
fn bellR(x: f32) -> f32 {
  let k = clamp((x + 0.36) / 0.36, 0.0, 1.0);
  return scene.jetR * (0.42 + 0.58 * sqrt(k));
}

@fragment
fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2f(pos.x - scene.origin.x, scene.origin.y - pos.y) / scene.scale;
  var col = vec3f(0.0);
  if (p.x >= 0.0 && p.x <= scene.span.x && abs(p.y) <= 0.5 * scene.span.y) {
    // radiance rows run bottom to top (row 0 at y = -span.y / 2), like the solver grids
    let uv = vec2f(p.x / scene.span.x, 0.5 + p.y / scene.span.y);
    col = textureSampleLevel(radiance, linearSampler, uv, 0.0).rgb;
  }
  // engine: bell from the throat to the exit, chamber behind it
  let px = 1.0 / scene.scale;
  let wall = 0.012;
  var solid = 0.0;
  var shade = 0.0;
  if (p.x > -0.36 && p.x <= 0.0) {
    let r = bellR(p.x);
    solid = smoothstep(r - px, r, abs(p.y)) * (1.0 - smoothstep(r + wall, r + wall + px, abs(p.y)));
    shade = 0.6 + 0.4 * (abs(p.y) - r) / wall;
  } else if (p.x > -0.56 && p.x <= -0.36) {
    let rc = 0.94 * scene.jetR;
    solid = 1.0 - smoothstep(rc, rc + px, abs(p.y));
    shade = 0.5 + 0.5 * (1.0 - abs(p.y) / rc);
  }
  if (solid > 0.0) {
    // dark metal, lit by the plume (more so near the exit)
    let lit = scene.glow * (0.2 + 0.8 * smoothstep(-0.56, 0.0, p.x)) * 0.02;
    col = mix(col, vec3f(0.004, 0.0045, 0.005) * shade + lit * shade, solid);
  }
  return vec4f(col, 1.0);
}
