// What the flame emits, in sim space: one rgba16float texel per point of a
// grid twice as fine as the gas solver's (emission per unit length of the
// planar slice), which depth.wgsl integrates along the line of sight and
// scene.wgsl draws. Linear HDR, no tone mapping here.
//
// Colour is physical: temperature -> radiance through a Planck x CIE lookup
// (blackbody.ts), absolute rather than normalised, so a 20% hotter cell is
// several times brighter. That is why real shock diamonds glow: the gas heats
// up behind each shock. Emissivity per propellant:
//   kerolox   sooty: soot glows as a grey body, orange and bright
//   methalox  little soot: a mostly clear plume, a blue band near the nozzle
//   hydrolox  almost invisible: faint, the hot Mach disk carries the show
//
// Prototype A: inside the shock window the temperature comes straight from
// the compressible solver, so its diamonds are the solver's own shocks.  Its
// temperatures are scaled to kelvin by kPerT (see flame-lab.ts).
// Prototype B: the gas solver can't form shocks, so the diamonds are drawn on
// the flow's material coordinates (age, eta) at the Prandtl-Pack spacing,
// fading where the jet core has mixed (core), so they bend and break with it.
import { Gas, bilin, lerp4 } from "./gas-common.wgsl";
import { Cfd, toPrim, bilinCfd, inWindow, jetMaterial } from "./cfd-common.wgsl";

struct Emit {
  size: vec2i,       // radiance texels
  mode: u32,         // 0: B, 1: A
  tAmbK: f32,        // ambient temperature, K
  gasE: f32,         // emissivity of the hot gas itself
  sootE: f32,        // emissivity per unit soot
  baseSoot: f32,     // soot the exhaust carries out of the chamber (per unit fuel)
  bandK: f32,        // strength of the band emission near the nozzle
  band: vec3f,       // its colour
  diamondK: f32,     // B: temperature added behind the procedural shocks, K
  cellL: f32,        // B: shock-cell length (Prandtl-Pack), domain units
  firstX: f32,       // B: distance to the first Mach disk
  jetU: f32,         // B: exit speed, to turn age into distance
  seam: vec2f,       // A: x range over which the window hands over to the plume
  kPerT: f32,        // A: kelvin per unit of the solver's temperature above ambient
  shockPow: f32,     // A: power of the density on the thermal glow (see below)
}

@group(0) @binding(0) var<uniform> gas: Gas;
@group(0) @binding(1) var<uniform> emit: Emit;
@group(0) @binding(2) var<uniform> cfd: Cfd;
@group(0) @binding(3) var<storage, read> sa: array<vec4f>;
@group(0) @binding(4) var<storage, read> sb: array<vec4f>;
@group(0) @binding(5) var<storage, read> near: array<vec4f>;
@group(0) @binding(6) var<storage, read> lut: array<vec4f>;
@group(0) @binding(7) var emission: texture_storage_2d<rgba16float, write>;

const LUT_N: f32 = 256.0;
const LUT_T0: f32 = 500.0;
const LUT_T1: f32 = 4500.0;

fn blackbody(tK: f32) -> vec3f {
  let x = clamp((tK - LUT_T0) / (LUT_T1 - LUT_T0), 0.0, 1.0) * (LUT_N - 1.0);
  let i = u32(floor(x));
  let j = min(i + 1u, u32(LUT_N) - 1u);
  return mix(lut[i].rgb, lut[j].rgb, fract(x));
}

// Temperature behind the procedural shocks of a parcel that left the nozzle
// `age` seconds ago at `eta` across the exit, with the core this intact.
fn diamonds(age: f32, eta: f32, core: f32) -> f32 {
  let ph = (age * emit.jetU - emit.firstX) / emit.cellL;
  if (ph < -0.4) { return 0.0; }
  let d = abs(ph - round(ph));
  // a lens around each Mach disk, widest at the disk
  let lens = smoothstep(-0.15, 0.15, 0.65 * max(0.0, 1.0 - d / 0.38) - abs(eta));
  // the disk itself: a thin, hot sheet across the core
  let disk = exp(-(d * d) / (0.05 * 0.05)) * smoothstep(0.45, 0.25, abs(eta));
  let fade = exp(-max(ph, 0.0) / 3.0);
  let intact = smoothstep(0.45, 0.85, core);
  return emit.diamondK * intact * fade * (0.55 * lens + disk);
}

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let t = vec2i(id.xy);
  if (any(t >= emit.size)) { return; }
  let span = vec2f(f32(gas.n.x), f32(gas.n.y)) * gas.h;
  let p = vec2f((f32(t.x) + 0.5) / f32(emit.size.x) * span.x, ((f32(t.y) + 0.5) / f32(emit.size.y) - 0.5) * span.y);

  let k = bilin(p, gas);
  let a = lerp4(sa[k.i00], sa[k.i10], sa[k.i01], sa[k.i11], k.f);
  let b = lerp4(sb[k.i00], sb[k.i10], sb[k.i01], sb[k.i11], k.f);
  var tK = emit.tAmbK + 1000.0 * a.x;
  var fuel = a.y;
  var core = b.z;
  // A: gas density relative to the exit's. Glowing soot and gas radiate in
  // proportion to how much of them there is, so the dense, hot gas behind each
  // shock shines and the thin, cool gas between them goes dark: most of the
  // diamonds' contrast. The gas solver downstream doesn't know density: its
  // plume has expanded and mixed with air, so it counts as thinner than the exit.
  let farDens = 0.7;
  var dens = farDens;

  if (emit.mode == 0u) {
    tK += diamonds(b.x, b.y, b.z);
  } else if (inWindow(p, cfd)) {
    let q = bilinCfd(p, cfd);
    let W = mix(mix(toPrim(near[q.i00]), toPrim(near[q.i10]), q.f.x), mix(toPrim(near[q.i01]), toPrim(near[q.i11]), q.f.x), q.f.y);
    // hand over to the plume near the window's right end and its top and bottom
    let halfH = 0.5 * f32(cfd.n.y) * cfd.d.y;
    let w = (1.0 - smoothstep(emit.seam.x, emit.seam.y, p.x)) * smoothstep(0.0, 0.12, halfH - abs(p.y));
    tK = mix(tK, emit.tAmbK + emit.kPerT * (W.w / W.x - 1.0), w);
    fuel = mix(fuel, clamp(0.2 * (W.w / W.x - 1.0), 0.0, 1.0) * jetMaterial(W, cfd), w);
    core = mix(core, 1.0, w);
    dens = mix(farDens, clamp(W.x * cfd.jetT / cfd.jetP, 0.05, 4.0), w);
  }

  let emissivity = emit.gasE * clamp(fuel + 0.3 * a.z, 0.0, 1.0) + emit.sootE * (a.z + emit.baseSoot * fuel);
  let bb = blackbody(tK);
  // the thermal glow goes as density to the shockPow: 1 for soot-rich kerolox,
  // steeper for the clean propellants, whose glow then gathers behind the
  // shocks (hot orange diamonds) and leaves the expanded gas to the band colour
  // (capped just above what the diamonds reach, so the far harder shock in
  // front of the pointer doesn't swell into a ball of light)
  var rad = bb * emissivity * pow(min(dens, 1.8), emit.shockPow);
  // band emission (methalox's blue, hydrolox's faint violet): chemiluminescence
  // where the exhaust is still reacting. It brightens with temperature, but
  // less steeply than glowing soot (square root of the thermal brightness), so
  // the hue moves with temperature: band-coloured where the jet has expanded
  // and cooled, white-hot behind the shocks, and the diamonds keep their contrast;
  // and less steeply with density than the thermal glow, so the shocks glow in
  // the thermal colour (orange) rather than a band-tinted pink
  rad += emit.band * emit.bandK * sqrt(dot(bb, vec3f(0.2126, 0.7152, 0.0722)) * dens) * fuel * core;
  // fade out toward the domain's open edges, so the plume leaves rather than being cut off
  let edge = smoothstep(0.0, 0.45, span.x - p.x) * smoothstep(0.0, 0.12, 0.5 * span.y - abs(p.y));
  textureStore(emission, t, vec4f(rad * edge, 1.0));
}
