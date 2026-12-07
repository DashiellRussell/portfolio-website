// Everything the gas solver's flow gets each step besides advection and
// pressure, cell by cell (in place):
//  - the jet: in prototype B the nozzle exit is an inflow of hot, fuel-rich
//    exhaust; in prototype A the near-field shock solver's solution is imposed
//    inside its window instead (one-way coupling: the window feeds the plume);
//  - afterburning, as in NVIDIA Flow's combustion model: unburnt fuel burns
//    where the jet has mixed with the surrounding air, heating the gas and
//    making soot; the gas then cools;
//  - material coordinates for the procedural diamonds of prototype B: `age`
//    (time since the gas left the nozzle), `eta` (where across the exit it
//    left, -1..1) and `core` (how intact the jet core still is), carried by the
//    flow so the diamonds bend with it and break up where it mixes;
//  - the pointer, as a probe that drags the gas toward its own velocity;
//  - a little buoyancy and damping (2D turbulence would otherwise pile its
//    energy into ever larger swirls).
//
// Fields: sa = (temperature above ambient in kK, fuel, soot, -),
//         sb = (age, eta, core, -).
import { Gas, cellPos, idx } from "./gas-common.wgsl";
import { Cfd, toPrim, bilinCfd, inWindow, jetMaterial } from "./cfd-common.wgsl";

struct Src {
  mode: u32,       // 0: B (nozzle inflow), 1: A (coupled to the shock window)
  jetU: f32,       // B: exit speed, domain units per second
  jetR: f32,       // exit radius
  jetT: f32,       // B: exit temperature above ambient, kK
  burn: f32,       // afterburning rate, 1/s
  heat: f32,       // kK per unit of fuel burnt
  soot: f32,       // soot per unit of fuel burnt
  cool: f32,       // cooling rate, 1/s
  coreDecay: f32,  // 1/s
  damp: f32,       // velocity damping, 1/s
  buoy: f32,       // buoyancy per kK
  aSpeed: f32,     // A: wall seconds -> solver time, so A's velocities -> domain units / s
  tAmb: f32,       // A: kK per unit of the solver's temperature above ambient (emit.wgsl's kPerT)
  fuelK: f32,      // A: fuel per unit of the solver's temperature excess
  stiff: f32,      // B: how hard the intact core holds its exit speed, 1/s
}

struct Probe {
  pos: vec2f,
  vel: vec2f,
  radius: f32,
  strength: f32,
}

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<uniform> src: Src;
@group(0) @binding(2) var<uniform> probe: Probe;
@group(0) @binding(3) var<uniform> cfd: Cfd;
@group(0) @binding(4) var<storage, read_write> vel: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> sa: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> sb: array<vec4f>;
@group(0) @binding(7) var<storage, read> near: array<vec4f>;

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= gas.n)) { return; }
  let i = idx(c, gas.n);
  let p = cellPos(c, gas);
  let dt = gas.dt;
  var u = vel[i].xy;
  var a = sa[i];
  var b = sb[i];

  // material clock
  b.x += dt;
  b.z *= exp(-src.coreDecay * dt);

  // afterburning where fuel meets air (1 - core ~ how mixed it is)
  let mixed = clamp(1.0 - b.z, 0.0, 1.0);
  let burnt = min(a.y, src.burn * a.y * mixed * dt);
  a.y -= burnt;
  a.x += src.heat * burnt;
  a.z += src.soot * burnt;
  a.x *= exp(-src.cool * dt);
  a.z *= exp(-0.4 * dt);

  u.y += src.buoy * a.x * dt;
  u *= exp(-src.damp * dt);

  if (src.mode == 0u) {
    // B: a supersonic core can't be pushed around by the pressure downstream
    // (nothing travels upstream in it), but a planar low-Mach jet can, and
    // flaps. So the still-intact core is held near its exit velocity; where it
    // has mixed out, or the pointer broke it, the gas is free.
    let hold = clamp(src.stiff * dt * smoothstep(0.3, 0.8, b.z), 0.0, 1.0);
    u = mix(u, vec2f(src.jetU, 0.0), hold);
    // nozzle exit: the first two columns inside the exit radius
    if (p.x < 2.0 * gas.h && abs(p.y) < src.jetR) {
      let e = p.y / src.jetR;
      u = vec2f(src.jetU, 0.0);
      a = vec4f(src.jetT * (1.0 - 0.3 * e * e), 1.0, 0.0, 0.0);
      b = vec4f(0.0, e, 1.0, 0.0);
    }
  } else if (inWindow(p, cfd)) {
    // inside the shock window the near-field solution is the plume's, fading
    // out over the window's last 0.15 units so there's no seam
    let ext = vec2f(f32(cfd.n.x) * cfd.d.x, 0.5 * f32(cfd.n.y) * cfd.d.y);
    let w = smoothstep(0.0, 0.15, ext.x - p.x) * smoothstep(0.0, 0.15, ext.y - abs(p.y));
    let k = bilinCfd(p, cfd);
    let W = mix(mix(toPrim(near[k.i00]), toPrim(near[k.i10]), k.f.x), mix(toPrim(near[k.i01]), toPrim(near[k.i11]), k.f.x), k.f.y);
    let T = W.w / W.x;
    u = mix(u, W.yz * src.aSpeed, w);
    a = mix(a, vec4f(src.tAmb * (T - 1.0), clamp(src.fuelK * (T - 1.0), 0.0, 1.0) * jetMaterial(W, cfd), a.z, 0.0), w);
    b = mix(b, vec4f(0.0, 0.0, clamp(0.5 * (T - 1.0), 0.0, 1.0), 0.0), w);
  }

  // probe: drag the gas toward the pointer's velocity
  if (probe.strength > 0.0) {
    let r = distance(p, probe.pos) / probe.radius;
    if (r < 1.0) {
      let w = probe.strength * (1.0 - r * r);
      u = mix(u, probe.vel, w);
      b.z *= 1.0 - 0.5 * w;
    }
  }

  vel[i] = vec4f(u, 0.0, 0.0);
  sa[i] = max(a, vec4f(0.0, 0.0, 0.0, 0.0));
  sb[i] = b;
}
