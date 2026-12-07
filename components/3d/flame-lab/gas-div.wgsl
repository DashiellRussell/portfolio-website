// Divergence of the gas velocity, with the boundaries as ghost velocities:
// on the left the exit (the jet) and the nozzle's base plate around it (no
// flow through it); everywhere else open air, which the jet draws in.
import { Gas, idx, cellPos } from "./gas-common.wgsl";

struct Bound {
  inflowR: f32,   // the exit's radius (B), or the shock window's half-height (A)
  inflowU: f32,   // the speed through it
}

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<uniform> bound: Bound;
@group(0) @binding(2) var<storage, read> vel: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> div: array<f32>;

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= gas.n)) { return; }
  let n = gas.n;
  let i = idx(c, n);
  var uw = vel[idx(c - vec2i(1, 0), n)].x;
  if (c.x == 0) {
    let y = abs(cellPos(c, gas).y);
    // exit: the jet; base plate: no flow through it; beyond: open air
    uw = select(select(vel[i].x, -vel[i].x, y < 0.18), bound.inflowU, y < bound.inflowR);
  }
  let ue = vel[idx(c + vec2i(1, 0), n)].x;
  let vs = vel[idx(c - vec2i(0, 1), n)].y;
  let vn = vel[idx(c + vec2i(0, 1), n)].y;
  div[i] = (ue - uw + vn - vs) / (2.0 * gas.h);
}
