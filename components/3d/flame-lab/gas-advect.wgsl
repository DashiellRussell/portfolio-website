// MacCormack advection (Selle et al. 2008), in two dispatches over all three
// carried fields at once: velocity, (temperature, fuel, soot, -) and
// (age, eta, core, -).
//   predict: hat = field sampled where each cell's gas came from (semi-Lagrangian)
//   correct: back-advect hat, and add half the round-trip error to hat, clamped
//            to the cells the forward sample read so it never makes new extrema.
// Second order where the flow is smooth, so the thin jet core stays sharp
// without a finer grid (GPU Gems 3 ch. 30: higher-order advection beats a
// bigger grid).
import { Gas, cellPos, idx, bilin, lerp4 } from "./gas-common.wgsl";

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<storage, read> vel: array<vec4f>;
@group(0) @binding(2) var<storage, read> sa: array<vec4f>;
@group(0) @binding(3) var<storage, read> sb: array<vec4f>;
// the three predictions in one buffer (velocity, sa, sb, a grid apart), which
// keeps the correct pass within WebGPU's default 8 storage buffers per kernel
@group(0) @binding(4) var<storage, read_write> hat: array<vec4f>;

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= gas.n)) { return; }
  let i = idx(c, gas.n);
  let p = cellPos(c, gas) - vel[i].xy * gas.dt;
  let b = bilin(p, gas);
  let m = gas.n.x * gas.n.y;
  hat[i] = vec4f(lerp4(vel[b.i00], vel[b.i10], vel[b.i01], vel[b.i11], b.f).xy, 0.0, 0.0);
  hat[m + i] = lerp4(sa[b.i00], sa[b.i10], sa[b.i01], sa[b.i11], b.f);
  hat[2 * m + i] = lerp4(sb[b.i00], sb[b.i10], sb[b.i01], sb[b.i11], b.f);
}
