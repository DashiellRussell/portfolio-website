// Shared by the flame lab's near-field shock solver: planar 2D compressible
// Euler (both halves, so a probe disturbs one side only) over a small window
// behind the nozzle exit, where the shock diamonds live. Cells are stretched
// along the jet (d.x = 2 d.y): the diamonds are long, and the time step is set
// by the axial signal speed, so long cells halve the steps.
//
// Units: ambient rho = p = 1. Cell (i, j) is centred at ((i + 0.5) d.x,
// (j + 0.5) d.y - n.y d.y / 2). State: conserved (rho, rho u, rho v, E).

export const GAM: f32 = 1.3;

export struct Cfd {
  n: vec2i,
  d: vec2f,
  dt: f32,
  jetR: f32,    // nozzle exit radius
  jetM: f32,    // exit Mach number
  jetP: f32,    // exit pressure / ambient (> 1: underexpanded, diamonds)
  jetT: f32,    // exit temperature / ambient
}

export fn toPrim(u: vec4f) -> vec4f {
  let r = max(u.x, 1e-4);
  let v = u.yz / r;
  let p = max((GAM - 1.0) * (u.w - 0.5 * r * dot(v, v)), 1e-4);
  return vec4f(r, v, p);
}

export fn toCons(W: vec4f) -> vec4f {
  return vec4f(W.x, W.x * W.yz, W.w / (GAM - 1.0) + 0.5 * W.x * dot(W.yz, W.yz));
}

export fn exitState(g: Cfd) -> vec4f {
  let rho = g.jetP / g.jetT;
  let c = sqrt(GAM * g.jetP / rho);
  return vec4f(rho, g.jetM * c, 0.0, g.jetP);
}

// How much of a cell's gas is exhaust, guessed from its speed (the solver
// carries no tracer): the jet moves at about its exit speed, while air the
// jet has only heated (at the nozzle's lip, in the base plate's corners)
// barely moves. Hot isn't enough to glow like exhaust: it has to be exhaust.
export fn jetMaterial(W: vec4f, g: Cfd) -> f32 {
  return smoothstep(0.15, 0.6, length(W.yz) / (g.jetM * sqrt(GAM * g.jetT)));
}

export fn cfdPos(c: vec2i, g: Cfd) -> vec2f {
  return vec2f((f32(c.x) + 0.5) * g.d.x, (f32(c.y) + 0.5) * g.d.y - 0.5 * f32(g.n.y) * g.d.y);
}

// Where cell c's state comes from, the window's boundaries as ghost cells:
// the nozzle exit (supersonic inflow) and a short base plate around it (a slip
// wall) on the left; open air everywhere else, held at ambient pressure so the
// window neither drains nor fills (gas leaves at its own state where it flows
// out supersonically, which the upwind fluxes then ignore anyway).
// x = buffer index, y = 0 interior, 1 the exit state, 2 mirror (negate u),
// 3 open air at ambient pressure.
// (WGSL can't pass a storage buffer to a function, so each shader reads it.)
export const BASE_R: f32 = 0.18;

export fn ghost(c: vec2i, g: Cfd) -> vec2i {
  let y = (f32(c.y) + 0.5) * g.d.y - 0.5 * f32(g.n.y) * g.d.y;
  if (c.x < 0) {
    if (abs(y) < g.jetR) { return vec2i(0, 1); }
    if (abs(y) < BASE_R) { return vec2i(clamp(c.y, 0, g.n.y - 1) * g.n.x + min(-c.x - 1, g.n.x - 1), 2); }
  }
  let q = clamp(c, vec2i(0), g.n - vec2i(1));
  let open = c.x < 0 || c.x >= g.n.x || c.y < 0 || c.y >= g.n.y;
  return vec2i(q.y * g.n.x + q.x, select(0, 3, open));
}

export struct CfdBilin {
  i00: i32,
  i10: i32,
  i01: i32,
  i11: i32,
  f: vec2f,
}

export fn bilinCfd(p: vec2f, g: Cfd) -> CfdBilin {
  let q = vec2f(p.x / g.d.x - 0.5, (p.y + 0.5 * f32(g.n.y) * g.d.y) / g.d.y - 0.5);
  let c = vec2i(floor(q));
  var b: CfdBilin;
  b.f = q - floor(q);
  let lo = vec2i(0);
  let hi = g.n - vec2i(1);
  let c00 = clamp(c, lo, hi);
  let c11 = clamp(c + vec2i(1), lo, hi);
  b.i00 = c00.y * g.n.x + c00.x;
  b.i10 = c00.y * g.n.x + c11.x;
  b.i01 = c11.y * g.n.x + c00.x;
  b.i11 = c11.y * g.n.x + c11.x;
  return b;
}

export fn inWindow(p: vec2f, g: Cfd) -> bool {
  return p.x >= 0.0 && p.x < f32(g.n.x) * g.d.x && abs(p.y) < 0.5 * f32(g.n.y) * g.d.y;
}
