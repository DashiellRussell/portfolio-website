// The flame in screen space (linear HDR): the sim-space radiance stretched over
// the canvas, and the engine in front of it: a body of revolution seen from
// the side, lit by a cool key light and by its own plume, with LOX frost on
// its cold end.
//
// The engine keeps the proportions of the site's earlier nozzle sim (injector
// face, chamber, converging section, throat, bell; in units of the exit
// radius, so it follows the radius slider), so the card's vapour layer still
// pours off its chamber. Its colours are given in display-linear terms and
// divided by the flame's exposure (`invExpo`), so the engine looks the same
// whatever the propellant's exposure.
struct Scene {
  origin: vec2f,   // px of the nozzle exit's centre (y down, as fragment coords)
  scale: f32,      // px per domain unit
  jetR: f32,       // exit radius
  span: vec2f,     // the radiance texture's extent in domain units (x, full height)
  glow: vec3f,     // the plume's light on the nozzle
  invExpo: f32,    // 1 / the flame's exposure
  time: f32,       // seconds, for the vapour
  frost: f32,      // 0..1
  mist: f32,       // 0..1: cold vapour sinking off the engine
  down: f32,       // 1: portrait, the jet firing down the canvas (+y to the right)
}

@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var radiance: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;

// engine stations, in exit radii along x (exit plane at 0)
const XI: f32 = -5.21;    // injector face
const XC1: f32 = -3.44;   // end of the cylindrical chamber
const XT: f32 = -2.6;     // throat
const RC: f32 = 0.99;     // chamber, inner
const RT: f32 = 0.448;    // throat, inner
const WALL: f32 = 0.19;
const DOME: f32 = 0.5;    // injector dome depth behind the face

fn ss(a: f32, b: f32, x: f32) -> f32 {
  let t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), f.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), f.x), f.y);
}
fn fbm(p: vec2f) -> f32 { return 0.5 * noise(p) + 0.3 * noise(p * 2.3 + 5.1) + 0.2 * noise(p * 5.1 + 1.7); }

// inner radius of the flow path (the old sim's nozR)
fn innerR(x: f32) -> f32 {
  if (x < XC1) { return RC; }
  if (x < XT) { return mix(RC, RT, ss(XC1, XT, x)); }
  let k = clamp((x - XT) / -XT, 0.0, 1.0);
  return RT + (1.0 - RT) * (1.0 - (1.0 - k) * (1.0 - k));
}

// outer radius of the hardware at x, or 0 where there is none
fn outerR(x: f32) -> f32 {
  if (x > 0.0 || x < XI - DOME) { return 0.0; }
  if (x < XI) {
    // injector dome
    let k = (XI - x) / DOME;
    return (RC + WALL) * sqrt(max(1.0 - k * k * k, 0.0));
  }
  // the bell's wall thins toward the exit
  let wall = mix(WALL, 0.09, ss(XT, 0.0, x));
  var r = innerR(x) + wall;
  // injector manifold ring, and the exit manifold (coolant inlet) at the lip
  r += 0.13 * ss(XI - 0.02, XI + 0.02, x) * (1.0 - ss(XI + 0.3, XI + 0.34, x));
  r += 0.07 * ss(-0.26, -0.22, x) * (1.0 - ss(-0.05, -0.02, x));
  return r;
}

// Metal under a cool key light, reflecting a dim sky and the plume beside it
// (to the right of the engine, so surfaces facing downstream pick up its colour)
fn env(r: vec3f, plume: f32) -> vec3f {
  let sky = mix(vec3f(0.006, 0.007, 0.009), vec3f(0.05, 0.056, 0.068), ss(-0.4, 0.7, r.y));
  return sky + scene.glow * 0.35 * plume * pow(max(r.x, 0.0), 3.0);
}
fn shade(n: vec3f, base: vec3f, rough: f32, metal: f32, plume: f32) -> vec3f {
  let key = normalize(vec3f(-0.35, 0.65, 0.7));
  let warm = normalize(vec3f(0.85, -0.05, 0.5));
  let v = vec3f(0.0, 0.0, 1.0);
  let shin = mix(160.0, 10.0, rough);
  let dk = max(dot(n, key), 0.0);
  let dw = max(dot(n, warm), 0.0);
  let sk = pow(max(dot(n, normalize(key + v)), 0.0), shin) * (1.0 - rough * 0.6);
  let sw = pow(max(dot(n, normalize(warm + v)), 0.0), shin) * (1.0 - rough * 0.6);
  let f0 = mix(vec3f(0.04), base, metal);
  let fres = f0 + (1.0 - f0) * pow(1.0 - max(n.z, 0.0), 5.0) * (1.0 - rough * 0.8);
  let diff = base * (1.0 - metal);
  let r = reflect(-v, n);
  var c = diff * (mix(vec3f(0.012, 0.014, 0.018), vec3f(0.03, 0.034, 0.04), 0.5 + 0.5 * n.y) + dk * vec3f(0.11, 0.115, 0.125));
  c += diff * dw * scene.glow * 0.25 * plume;
  c += fres * env(r, plume) * (1.0 - rough * 0.5);
  c += f0 * (sk * vec3f(0.5, 0.53, 0.58) + sw * scene.glow * 0.6 * plume);
  return c;
}

@fragment
fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let d = pos.xy - scene.origin;
  let p = select(vec2f(d.x, -d.y), d.yx, scene.down > 0.5) / scene.scale;
  var col = vec3f(0.0);
  if (p.x >= 0.0 && p.x <= scene.span.x && abs(p.y) <= 0.5 * scene.span.y) {
    // radiance rows run bottom to top (row 0 at y = -span.y / 2), like the solver grids
    let uv = vec2f(p.x / scene.span.x, 0.5 + p.y / scene.span.y);
    col = textureSampleLevel(radiance, linearSampler, uv, 0.0).rgb;
  }

  // the engine, in exit radii
  let R = scene.jetR;
  let u = p / R;
  let px = 1.0 / (scene.scale * R);
  let ie = scene.invExpo;
  // the plume's light falls off toward the injector
  let plume = 0.15 + 0.85 * ss(XI, 0.0, u.x);

  // frost cover along the engine: full at the injector end, gone past the throat
  let along = 1.0 - ss(-4.4, XT + 0.3, u.x);
  let fp = vec2f(u.x * 5.0, u.y * 5.0);
  // fine detail fades out where it would be under ~3 px (it would only alias)
  let lod = ss(0.5, 0.2, 12.0 * px);
  let fn0 = fbm(fp);
  let under = select(ss(0.3, -1.1, u.y), 0.5, scene.down > 0.5);
  let cover = ss(0.3, 0.6, along * (0.55 + 0.5 * fn0) + under * 0.22 * along) * scene.frost;

  var r = outerR(u.x);
  // frost thickens the silhouette, roughly
  r += select(0.0, 1.0, r > 0.0) * cover * (0.04 + 0.06 * fbm(vec2f(u.x * 18.0, sign(u.y) * 3.0)));
  var solid = 0.0;
  var ec = vec3f(0.0);
  if (r > 0.0) {
    solid = ss(px, -px, abs(u.y) - r) * ss(px, -px, u.x);
  }
  if (solid > 0.0) {
    let ny = clamp(u.y / r, -1.0, 1.0);
    let nz = sqrt(max(1.0 - ny * ny, 0.0));
    let drdx = (outerR(u.x + 0.02) - outerR(u.x - 0.02)) / 0.04;
    let theta = asin(ny);
    var n = normalize(vec3f(-drdx * nz, ny, nz));
    var base = vec3f(0.55, 0.57, 0.6);   // steel
    var rough = 0.35;
    var metal = 0.9;
    if (u.x > XC1 - 0.1) {
      // the regeneratively cooled throat and bell: bronze coolant tubes,
      // seen as ridges around the circumference
      let tubes = cos(theta * 46.0);
      n = normalize(n + vec3f(0.0, -0.12 * sin(theta * 46.0) * nz, 0.0));
      base = mix(vec3f(0.62, 0.38, 0.24), vec3f(0.42, 0.3, 0.28), ss(XT, 0.0, u.x));
      // heat tint toward the exit: straw, then blue-violet
      base = mix(base, vec3f(0.3, 0.26, 0.36), ss(-1.2, -0.2, u.x) * 0.7);
      base *= 0.82 + 0.18 * tubes;
      rough = 0.42;
    }
    // manifold rings: smoother, brighter steel
    let ringI = ss(XI - 0.02, XI + 0.02, u.x) * (1.0 - ss(XI + 0.3, XI + 0.34, u.x));
    let ringE = ss(-0.26, -0.22, u.x) * (1.0 - ss(-0.05, -0.02, u.x));
    base = mix(base, vec3f(0.6, 0.62, 0.66), max(ringI, ringE));
    rough = mix(rough, 0.22, max(ringI, ringE));
    // grime and machining marks
    base *= 0.85 + 0.15 * noise(vec2f(u.x * 30.0, theta * 6.0));
    ec = shade(n, base, rough, metal, plume);
    // the long highlights a body of revolution catches: the key light along
    // the top, the plume along the downstream-facing flare
    ec += base * (exp(-pow((ny - 0.5) * 5.0, 2.0)) * vec3f(0.16, 0.17, 0.18) + exp(-pow((ny + 0.05) * 4.0, 2.0)) * scene.glow * 0.15 * plume * max(drdx, 0.0)) * (1.0 - rough * 0.5);
    // the lip runs red-hot: radiatively cooled at the very exit
    let hot = ss(-0.6, 0.0, u.x) * (1.0 - ringE * 0.6);
    ec += vec3f(0.9, 0.22, 0.04) * 0.22 * hot * hot * (0.5 + 0.5 * nz);

    // rime: LOX chill-down frosts the cold end, thickest underneath where drips collect
    if (cover > 0.0) {
      let fine = mix(0.5, noise(fp * 2.4 + 9.0), lod);
      let rn = normalize(n + vec3f((fine - 0.5) * 0.6, (fn0 - 0.5) * 0.8, 0.0));
      let lit = max(dot(rn, normalize(vec3f(-0.35, 0.65, 0.7))), 0.0);
      var rime = shade(rn, vec3f(0.8, 0.86, 0.92), 0.9, 0.0, plume) * (1.3 + 0.9 * fine);
      // crystal sparkle on the lit side
      rime += vec3f(0.35, 0.38, 0.42) * ss(0.88, 1.0, noise(fp * 5.0 + 3.0)) * lit * lod;
      // thin frost lets the metal show through
      rime = mix(ec, rime, ss(0.0, 0.5, cover + 0.25 * fine));
      ec = mix(ec, rime, cover);
    }
  }

  // icicles hanging off the frosted underside (not in portrait, where that side isn't down)
  if (scene.frost > 0.0 && scene.down < 0.5 && u.y < 0.0 && u.x > XI - DOME && u.x < XT) {
    let cell = floor(u.x * 5.0);
    let h = hash(vec2f(cell, 7.0));
    let cx = (cell + 0.3 + 0.4 * hash(vec2f(cell, 3.0))) / 5.0;
    let top = outerR(cx);
    let len = (0.12 + 0.45 * hash(vec2f(cell, 11.0))) * along * scene.frost;
    let t = (-u.y - top) / max(len, 1e-3);
    let w = 0.07 * (1.0 - t);
    if (h > 0.45 && top > 0.0 && t > -0.2 && t < 1.0 && abs(u.x - cx) < w) {
      let nx = (u.x - cx) / max(w, 1e-3);
      let n = normalize(vec3f(nx, -0.2, sqrt(max(1.0 - nx * nx, 0.0))));
      let ice = shade(n, vec3f(0.6, 0.7, 0.8), 0.15, 0.0, plume) + vec3f(0.01, 0.013, 0.016);
      let a = ss(1.0, 0.85, t);
      ec = mix(ec, ice, a * (1.0 - solid));
      solid = max(solid, a);
    }
  }

  var outA = 0.0;
  if (solid > 0.0) {
    col = mix(col, ec * ie, solid);
    outA = solid;
  }

  // cold vapour sinking off the frosted underside, drifting downstream a little
  if (scene.mist > 0.0 && u.x > XI - 1.2 && u.x < XT + 1.2) {
    let below = -u.y - max(outerR(clamp(u.x, XI - DOME + 0.01, XT)), 0.6);
    if (below > -0.2) {
      let q = vec2f(u.x * 0.7 - scene.time * 0.08, (u.y + scene.time * 0.45) * 0.55);
      let d = fbm(q) * fbm(q * 1.6 + 3.3);
      let fade = ss(-0.2, 0.4, below) * exp(-max(below, 0.0) / 2.2)
        * ss(XI - 1.2, XI - 0.2, u.x) * (1.0 - ss(XT - 0.6, XT + 1.2, u.x)) * (1.0 - solid);
      let a = clamp(d * d * 5.0 * fade * scene.mist, 0.0, 0.5);
      let mc = (vec3f(0.05, 0.056, 0.064) + scene.glow * 0.06 * plume) * ie;
      col = mix(col, mc, a);
      outA = max(outA, a);
    }
  }
  return vec4f(col, outA);
}
