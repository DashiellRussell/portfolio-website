// One half-sweep of red-black SOR on the pressure Poisson equation, in place:
// cells of one colour update from their four neighbours (all the other
// colour), over-relaxed. It converges far faster than Jacobi for the same
// number of passes, which a fast jet needs: a weak projection leaves the
// flow compressible and the jet spreads and stalls. Ghost pressures: zero
// outside the open sides, mirrored at the nozzle's base plate.
import { Gas, idx } from "./gas-common.wgsl";

struct Sweep {
  color: u32,
  omega: f32,
}

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<uniform> sweep: Sweep;
@group(0) @binding(2) var<storage, read> div: array<f32>;
@group(0) @binding(3) var<storage, read_write> pres: array<f32>;

const BASE_R: f32 = 0.18;

fn pAt(c: vec2i, own: f32) -> f32 {
  if (c.x < 0) { return select(0.0, own, abs((f32(c.y) + 0.5) * gas.h - 0.5 * f32(gas.n.y) * gas.h) < BASE_R); }
  if (c.x >= gas.n.x || c.y < 0 || c.y >= gas.n.y) { return 0.0; }
  return pres[c.y * gas.n.x + c.x];
}

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  // each thread owns one cell of this colour: x is doubled and offset by row
  let c = vec2i(2 * i32(id.x) + ((i32(id.y) + i32(sweep.color)) & 1), i32(id.y));
  if (any(c >= gas.n)) { return; }
  let i = idx(c, gas.n);
  let own = pres[i];
  let s = pAt(c - vec2i(1, 0), own) + pAt(c + vec2i(1, 0), own) + pAt(c - vec2i(0, 1), own) + pAt(c + vec2i(0, 1), own);
  let gs = 0.25 * (s - gas.h * gas.h * div[i]);
  pres[i] = mix(own, gs, sweep.omega);
}
