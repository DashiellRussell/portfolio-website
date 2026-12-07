// Subtracts the pressure gradient, leaving the velocity divergence-free.
import { Gas, idx } from "./gas-common.wgsl";

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<storage, read> pres: array<f32>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4f>;

// the nozzle's base plate (|y| < BASE_R) is a wall; the rest of the left side is open air
const BASE_R: f32 = 0.18;

fn pAt(c: vec2i, own: f32) -> f32 {
  if (c.x < 0) { return select(0.0, own, abs((f32(c.y) + 0.5) * gas.h - 0.5 * f32(gas.n.y) * gas.h) < BASE_R); }
  if (c.x >= gas.n.x || c.y < 0 || c.y >= gas.n.y) { return 0.0; }
  return pres[c.y * gas.n.x + c.x];
}

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= gas.n)) { return; }
  let i = idx(c, gas.n);
  let own = pres[i];
  let g = vec2f(pAt(c + vec2i(1, 0), own) - pAt(c - vec2i(1, 0), own), pAt(c + vec2i(0, 1), own) - pAt(c - vec2i(0, 1), own));
  vel[i] = vec4f(vel[i].xy - g / (2.0 * gas.h), 0.0, 0.0);
}
