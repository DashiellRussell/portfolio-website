// Vorticity confinement (Fedkiw, Stam & Jensen 2001): puts back the small
// swirls a coarse grid's numerical diffusion smooths away, as every real-time
// fire tool does.
import { Gas, idx } from "./gas-common.wgsl";

struct Confine {
  eps: f32,
}

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<uniform> confine: Confine;
@group(0) @binding(2) var<storage, read> curl: array<f32>;
@group(0) @binding(3) var<storage, read_write> vel: array<vec4f>;

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= gas.n)) { return; }
  let n = gas.n;
  let i = idx(c, n);
  let g = vec2f(
    abs(curl[idx(c + vec2i(1, 0), n)]) - abs(curl[idx(c - vec2i(1, 0), n)]),
    abs(curl[idx(c + vec2i(0, 1), n)]) - abs(curl[idx(c - vec2i(0, 1), n)]),
  );
  let N = g / (length(g) + 1e-5);
  let w = curl[i];
  let f = confine.eps * gas.h * vec2f(N.y * w, -N.x * w);
  vel[i] = vec4f(vel[i].xy + f * gas.dt, 0.0, 0.0);
}
