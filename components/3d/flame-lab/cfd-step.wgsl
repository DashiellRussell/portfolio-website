// One SSP-RK2 stage of the near-field shock solver (cfd-common.wgsl):
//   dst = a * base + b * (src + dt L(src))
// stage 1: a = 0, b = 1; stage 2: a = b = 1/2 with base = the step's input.
// L: MUSCL reconstruction of the primitives with van Leer slopes, HLLC fluxes
// on every face. Planar, so no axis source terms and no axis singularity.
//
// The pointer is a probe in the flow (Brinkman penalisation): inside it the
// gas is relaxed toward the probe's velocity, so a still cursor is an obstacle
// the jet shocks around and a moving one drags it, on its own side only.
import { GAM, Cfd, toPrim, toCons, exitState, cfdPos, ghost } from "./cfd-common.wgsl";

struct Stage {
  a: f32,
  b: f32,
}

struct Probe {
  pos: vec2f,
  vel: vec2f,
  radius: f32,
  strength: f32,
}

@group(0) @binding(0) var<uniform> cfd: Cfd;
@group(0) @binding(1) var<uniform> stage: Stage;
@group(0) @binding(2) var<uniform> probe: Probe;
@group(0) @binding(3) var<storage, read> base: array<vec4f>;
@group(0) @binding(4) var<storage, read> src: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> dst: array<vec4f>;

fn prim(c: vec2i) -> vec4f {
  let g = ghost(c, cfd);
  if (g.y == 1) { return exitState(cfd); }
  var W = toPrim(src[g.x]);
  if (g.y == 2) { W.y = -W.y; }
  if (g.y == 3) {
    // open air: gas leaving keeps its state at ambient pressure; air drawn
    // in comes from still air at ambient (copying the velocity instead would
    // let the inflow run away)
    let inward = dot(W.yz, vec2f(c - clamp(c, vec2i(0), cfd.n - vec2i(1)))) < 0.0;
    W = select(vec4f(W.x, W.yz, 1.0), vec4f(1.0, 0.0, 0.0, 1.0), inward);
  }
  return W;
}

fn vl(a: vec4f, b: vec4f) -> vec4f {
  let ab = a * b;
  return select(vec4f(0.0), 2.0 * ab / (a + b), ab > vec4f(0.0));
}

// HLLC flux along x for left/right primitive states (rho, u, v, p).
fn hllc(L: vec4f, R: vec4f) -> vec4f {
  let cl = sqrt(GAM * L.w / L.x);
  let cr = sqrt(GAM * R.w / R.x);
  let sl = min(L.y - cl, R.y - cr);
  let sr = max(L.y + cl, R.y + cr);
  let El = L.w / (GAM - 1.0) + 0.5 * L.x * (L.y * L.y + L.z * L.z);
  let Er = R.w / (GAM - 1.0) + 0.5 * R.x * (R.y * R.y + R.z * R.z);
  let Fl = vec4f(L.x * L.y, L.x * L.y * L.y + L.w, L.x * L.y * L.z, (El + L.w) * L.y);
  let Fr = vec4f(R.x * R.y, R.x * R.y * R.y + R.w, R.x * R.y * R.z, (Er + R.w) * R.y);
  if (sl >= 0.0) { return Fl; }
  if (sr <= 0.0) { return Fr; }
  let sm = (R.w - L.w + L.x * L.y * (sl - L.y) - R.x * R.y * (sr - R.y)) / (L.x * (sl - L.y) - R.x * (sr - R.y));
  if (sm >= 0.0) {
    let k = L.x * (sl - L.y) / (sl - sm);
    let Us = vec4f(k, k * sm, k * L.z, k * (El / L.x + (sm - L.y) * (sm + L.w / (L.x * (sl - L.y)))));
    let Ul = vec4f(L.x, L.x * L.y, L.x * L.z, El);
    return Fl + sl * (Us - Ul);
  }
  let k = R.x * (sr - R.y) / (sr - sm);
  let Us = vec4f(k, k * sm, k * R.z, k * (Er / R.x + (sm - R.y) * (sm + R.w / (R.x * (sr - R.y)))));
  let Ur = vec4f(R.x, R.x * R.y, R.x * R.z, Er);
  return Fr + sr * (Us - Ur);
}

fn swapUV(W: vec4f) -> vec4f { return vec4f(W.x, W.z, W.y, W.w); }

// Flux through the face between cells a (low side) and a + e, reconstructed
// from the four cells around it. Along y the velocity components swap.
fn face(a: vec2i, e: vec2i, alongY: bool) -> vec4f {
  let w0 = prim(a - e);
  let w1 = prim(a);
  let w2 = prim(a + e);
  let w3 = prim(a + 2 * e);
  var L = w1 + 0.5 * vl(w1 - w0, w2 - w1);
  var R = w2 - 0.5 * vl(w2 - w1, w3 - w2);
  // keep the reconstruction physical
  if (L.x <= 0.0 || L.w <= 0.0) { L = w1; }
  if (R.x <= 0.0 || R.w <= 0.0) { R = w2; }
  if (alongY) {
    let F = hllc(swapUV(L), swapUV(R));
    return vec4f(F.x, F.z, F.y, F.w);
  }
  return hllc(L, R);
}

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= cfd.n)) { return; }
  let i = c.y * cfd.n.x + c.x;
  let ex = vec2i(1, 0);
  let ey = vec2i(0, 1);
  let Fw = face(c - ex, ex, false);
  let Fe = face(c, ex, false);
  let Gs = face(c - ey, ey, true);
  let Gn = face(c, ey, true);
  let U = src[i];
  var Un = U - cfd.dt * ((Fe - Fw) / cfd.d.x + (Gn - Gs) / cfd.d.y);

  // probe
  if (probe.strength > 0.0) {
    let r = distance(cfdPos(c, cfd), probe.pos) / probe.radius;
    if (r < 1.0) {
      var W = toPrim(Un);
      let w = probe.strength * (1.0 - r * r);
      W = vec4f(W.x, mix(W.yz, probe.vel, w), W.w);
      Un = toCons(W);
    }
  }

  var out = stage.a * base[i] + stage.b * Un;
  // a cell that went unphysical (it shouldn't) falls back to ambient air
  let W = toPrim(out);
  if (!(out.x > 1e-4) || !(W.w > 1e-4) || out.x != out.x || out.w != out.w) {
    out = toCons(vec4f(1.0, 0.0, 0.0, 1.0));
  }
  dst[i] = out;
}
