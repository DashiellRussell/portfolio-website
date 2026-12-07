// Shared by the flame lab's gas solver: a planar (full, both halves) 2D
// low-Mach "pyro" solver in the Stable Fluids family, as real-time fire tools
// run it (NVIDIA Flow, EmberGen, Niagara's 2D gas). No sound waves, so it takes
// a few large steps per frame instead of a compressible solver's hundreds.
//
// Domain: x in [0, n.x h] downstream of the nozzle exit (at x = 0), y in
// [-n.y h / 2, n.y h / 2] with the jet on y = 0. Cell (i, j) is centred at
// ((i + 0.5) h, (j + 0.5) h - n.y h / 2). Every field is a storage buffer,
// row-major.

export struct Gas {
  n: vec2i,
  h: f32,
  dt: f32,
}

export fn cellPos(c: vec2i, g: Gas) -> vec2f {
  return vec2f((f32(c.x) + 0.5) * g.h, (f32(c.y) + 0.5) * g.h - 0.5 * f32(g.n.y) * g.h);
}

export fn idx(c: vec2i, n: vec2i) -> i32 {
  let q = clamp(c, vec2i(0), n - vec2i(1));
  return q.y * n.x + q.x;
}

// Bilinear interpolation weights for a world position: the four cells around
// it (clamped at the edges) and the fractions between them.
export struct Bilin {
  i00: i32,
  i10: i32,
  i01: i32,
  i11: i32,
  f: vec2f,
}

export fn bilin(p: vec2f, g: Gas) -> Bilin {
  let q = vec2f(p.x / g.h - 0.5, (p.y + 0.5 * f32(g.n.y) * g.h) / g.h - 0.5);
  let c = vec2i(floor(q));
  var b: Bilin;
  b.f = q - floor(q);
  b.i00 = idx(c, g.n);
  b.i10 = idx(c + vec2i(1, 0), g.n);
  b.i01 = idx(c + vec2i(0, 1), g.n);
  b.i11 = idx(c + vec2i(1, 1), g.n);
  return b;
}

export fn lerp4(a: vec4f, b: vec4f, c: vec4f, d: vec4f, f: vec2f) -> vec4f {
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
