// Vorticity of the gas (for vorticity confinement, gas-confine.wgsl).
import { Gas, idx } from "./gas-common.wgsl";

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<storage, read> vel: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> curl: array<f32>;

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= gas.n)) { return; }
  let n = gas.n;
  let dv = vel[idx(c + vec2i(1, 0), n)].y - vel[idx(c - vec2i(1, 0), n)].y;
  let du = vel[idx(c + vec2i(0, 1), n)].x - vel[idx(c - vec2i(0, 1), n)].x;
  curl[idx(c, n)] = (dv - du) / (2.0 * gas.h);
}
