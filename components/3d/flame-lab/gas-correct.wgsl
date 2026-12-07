// MacCormack's second half: see gas-advect.wgsl.
import { Gas, cellPos, idx, bilin, Bilin, lerp4 } from "./gas-common.wgsl";

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<storage, read> vel: array<vec4f>;
@group(0) @binding(2) var<storage, read> sa: array<vec4f>;
@group(0) @binding(3) var<storage, read> sb: array<vec4f>;
@group(0) @binding(4) var<storage, read> hat: array<vec4f>;   // velocity, sa, sb, a grid apart
@group(0) @binding(5) var<storage, read_write> velOut: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> saOut: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> sbOut: array<vec4f>;

fn hatAt(field: i32, b: Bilin) -> vec4f {
  let o = field * gas.n.x * gas.n.y;
  return lerp4(hat[o + b.i00], hat[o + b.i10], hat[o + b.i01], hat[o + b.i11], b.f);
}

fn correct(phi: vec4f, hat: vec4f, back: vec4f, a: vec4f, b: vec4f, c: vec4f, d: vec4f) -> vec4f {
  let lo = min(min(a, b), min(c, d));
  let hi = max(max(a, b), max(c, d));
  return clamp(hat + 0.5 * (phi - back), lo, hi);
}

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= gas.n)) { return; }
  let i = idx(c, gas.n);
  let x = cellPos(c, gas);
  let u = vel[i].xy;
  // where the forward sample came from (for the clamp), and where hat goes back to
  let f = bilin(x - u * gas.dt, gas);
  let r = bilin(x + u * gas.dt, gas);
  let m = gas.n.x * gas.n.y;
  velOut[i] = correct(vel[i], hat[i], hatAt(0, r), vel[f.i00], vel[f.i10], vel[f.i01], vel[f.i11]);
  saOut[i] = correct(sa[i], hat[m + i], hatAt(1, r), sa[f.i00], sa[f.i10], sa[f.i01], sa[f.i11]);
  sbOut[i] = correct(sb[i], hat[2 * m + i], hatAt(2, r), sb[f.i00], sb[f.i10], sb[f.i01], sb[f.i11]);
}
