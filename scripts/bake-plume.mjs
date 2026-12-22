// Solves the rocket card's exhaust jet once, offline, and writes the result as
// the small field texture the card ray-marches (components/3d/plume/).
//
//   node scripts/bake-plume.mjs [--quick] [--mach 2.6 --angle 5 --t 6.5 --mix 0.008]
//
// It solves the jet at a range of throttle settings (`STATES`: the exit
// pressure rises with the chamber's, from badly overexpanded to slightly
// underexpanded), so the card can slide between them: that is what makes the
// shock diamonds form at ignition and shift with thrust.
//
// Not part of the build: run it only to change the jet, and commit the output
// (public/sims/plume.bin).
//
// The jet is a steady, axisymmetric, compressible one: Euler (MUSCL + HLLC)
// marched to steady state with local time steps, plus a mixing-length eddy
// viscosity for the turbulent shear layer, and a conserved scalar Z (1 in
// exhaust, 0 in air) that says how far the two have mixed. Its shock diamonds
// are the solver's own.
//
// Units: lengths in nozzle exit diameters (exit plane at x = 0), pressure,
// density and temperature relative to the ambient air's.
import { writeFileSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { fileURLToPath } from "node:url"
import { availableParallelism } from "node:os"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"

const args = isMainThread ? process.argv.slice(2) : workerData.args
const opt = (k, d) => (args.includes(`--${k}`) ? Number(args[args.indexOf(`--${k}`) + 1]) : d)
const outArg = args.includes("--out") ? args[args.indexOf("--out") + 1] : null
const quick = args.includes("--quick")

const G = 1.22 // hot combustion products
const EXIT = { mach: opt("mach", 2.6), p: isMainThread ? 1 : workerData.p, t: opt("t", 6.5), angle: (opt("angle", 5) * Math.PI) / 180 }
const MIX = opt("mix", 0.008) // eddy viscosity / (jet speed x shear layer width)
/** Eddy viscosity of a jet's shear layer: it grows with the layer, downstream. */
const nuT = (x) => MIX * EXIT.mach * Math.sqrt(G * EXIT.t) * (0.03 + 0.07 * x)
const LX = 15
const COFLOW = 0.6 // some wind along the jet keeps the still air from rolling up

// what the card gets
const OUT_W = 384
const OUT_H = 64
const OUT_R = 1.6
/** Exit pressure over ambient at each throttle setting, evenly spaced in the texture. */
const STATES = [0.22, 0.28, 0.35, 0.43, 0.52, 0.62, 0.73, 0.85, 0.98, 1.12, 1.27, 1.43]

const RHO = 0, U = 1, V = 2, P = 3, Z = 4, NV = 5

function grid(res) {
  const nx = Math.round(LX * res)
  const dx = LX / nx
  // radial faces: uniform through the jet, then stretching out to the far field
  const dr0 = 1 / (res * 1.2)
  const rf = [0]
  let d = dr0
  while (rf.at(-1) < 4.5) {
    if (rf.at(-1) > 0.85) d = Math.min(d * 1.07, 0.3)
    rf.push(rf.at(-1) + d)
  }
  const nr = rf.length - 1
  return { nx, nr, dx, rf: Float64Array.from(rf), rc: Float64Array.from({ length: nr }, (_, j) => 0.5 * (rf[j] + rf[j + 1])) }
}

function exitState(r) {
  const c = Math.sqrt(G * EXIT.t)
  const k = r / 0.5
  // a thin boundary layer on the bell's wall
  const bl = Math.pow(Math.min(1, Math.max(0, (1 - k) / 0.08)), 1 / 5)
  const q = EXIT.mach * c * (0.25 + 0.75 * bl)
  const a = EXIT.angle * k
  return [EXIT.p / EXIT.t, q * Math.cos(a), q * Math.sin(a), EXIT.p, 1]
}

function init(g, from) {
  const w = new Float64Array(g.nx * g.nr * NV)
  for (let j = 0; j < g.nr; j++)
    for (let i = 0; i < g.nx; i++) {
      const o = (j * g.nx + i) * NV
      if (from) {
        const fi = Math.min(from.g.nx - 1.001, Math.max(0, ((i + 0.5) * g.dx) / from.g.dx - 0.5))
        let jj = 0
        while (jj < from.g.nr - 2 && from.g.rc[jj + 1] < g.rc[j]) jj++
        const fr = Math.min(1, Math.max(0, (g.rc[j] - from.g.rc[jj]) / (from.g.rc[jj + 1] - from.g.rc[jj])))
        const i0 = Math.floor(fi), fx = fi - i0
        const at = (jjj, iii, v) => from.w[(jjj * from.g.nx + iii) * NV + v]
        for (let v = 0; v < NV; v++)
          w[o + v] = (at(jj, i0, v) * (1 - fx) + at(jj, i0 + 1, v) * fx) * (1 - fr) + (at(jj + 1, i0, v) * (1 - fx) + at(jj + 1, i0 + 1, v) * fx) * fr
      } else {
        const s = g.rc[j] < 0.5 ? exitState(g.rc[j]) : [1, COFLOW, 0, 1, 0]
        s[P] = 1
        if (g.rc[j] < 0.5) s[RHO] = 1 / EXIT.t
        for (let v = 0; v < NV; v++) w[o + v] = s[v]
      }
    }
  return w
}

const F = new Float64Array(NV)
/** HLLC flux of (rho, un, ut, p, z) states; mass, normal and tangential momentum, energy, rho z. */
function hllc(rl, ul, tl, pl, zl, rr, ur, tr, pr, zr) {
  const cl = Math.sqrt((G * pl) / rl), cr = Math.sqrt((G * pr) / rr)
  const sql = Math.sqrt(rl), sqr = Math.sqrt(rr), iw = 1 / (sql + sqr)
  const hl = (G / (G - 1)) * (pl / rl) + 0.5 * (ul * ul + tl * tl)
  const hr = (G / (G - 1)) * (pr / rr) + 0.5 * (ur * ur + tr * tr)
  const ua = (sql * ul + sqr * ur) * iw, ta = (sql * tl + sqr * tr) * iw, ha = (sql * hl + sqr * hr) * iw
  const ca = Math.sqrt(Math.max((G - 1) * (ha - 0.5 * (ua * ua + ta * ta)), 1e-6))
  const sl = Math.min(ul - cl, ua - ca), sr = Math.max(ur + cr, ua + ca)
  const sm = (pr - pl + rl * ul * (sl - ul) - rr * ur * (sr - ur)) / (rl * (sl - ul) - rr * (sr - ur))
  if (sm >= 0) {
    const m = rl * ul, e = rl * hl - pl
    if (sl >= 0) { F[0] = m; F[1] = m * ul + pl; F[2] = m * tl; F[3] = m * hl; F[4] = m * zl; return }
    const k = (rl * (sl - ul)) / (sl - sm)
    F[0] = m + sl * (k - rl)
    F[1] = m * ul + pl + sl * (k * sm - m)
    F[2] = m * tl + sl * (k * tl - rl * tl)
    F[3] = m * hl + sl * (k * (e / rl + (sm - ul) * (sm + pl / (rl * (sl - ul)))) - e)
    F[4] = F[0] * zl
  } else {
    const m = rr * ur, e = rr * hr - pr
    if (sr <= 0) { F[0] = m; F[1] = m * ur + pr; F[2] = m * tr; F[3] = m * hr; F[4] = m * zr; return }
    const k = (rr * (sr - ur)) / (sr - sm)
    F[0] = m + sr * (k - rr)
    F[1] = m * ur + pr + sr * (k * sm - m)
    F[2] = m * tr + sr * (k * tr - rr * tr)
    F[3] = m * hr + sr * (k * (e / rr + (sm - ur) * (sm + pr / (rr * (sr - ur)))) - e)
    F[4] = F[0] * zr
  }
}

const vl = (a, b) => (a * b <= 0 ? 0 : (2 * a * b) / (a + b))

function residual(g, w, R) {
  const { nx, nr, dx, rf, rc } = g
  R.fill(0)
  const L = new Float64Array(NV), Q = new Float64Array(NV)
  // ghost-aware read: gi < 0 is the inflow plane, gj < 0 mirrors on the axis
  const get = (i, j, v) => {
    if (i < 0) {
      if (rc[Math.max(j, 0)] < 0.5) return exitState(rc[Math.max(j, 0)])[v]
      const o = Math.max(j, 0) * nx * NV
      return v === U ? COFLOW : v === P ? w[o + P] : v === RHO ? 1 : 0
    }
    if (i >= nx) i = nx - 1
    if (j < 0) return (v === V ? -1 : 1) * w[((-1 - j) * nx + i) * NV + v]
    if (j >= nr) return v === P ? 1 : v === RHO ? 1 : v === U ? COFLOW : v === V ? w[((nr - 1) * nx + i) * NV + V] : 0
    return w[(j * nx + i) * NV + v]
  }
  const inflow = Array.from({ length: nr }, (_, j) => (rc[j] < 0.5 ? exitState(rc[j]) : null))
  for (let j = 0; j < nr; j++)
    for (let i = 0; i <= nx; i++) {
      for (let v = 0; v < NV; v++) {
        let a, b, c, d
        if (i >= 2 && i < nx - 1) {
          const o = (j * nx + i) * NV + v
          a = w[o - 2 * NV]; b = w[o - NV]; c = w[o]; d = w[o + NV]
        } else {
          a = i < 2 && inflow[j] ? (i === 1 || i === 0 ? inflow[j][v] : 0) : get(i - 2, j, v)
          b = i === 0 && inflow[j] ? inflow[j][v] : get(i - 1, j, v)
          c = get(i, j, v); d = get(i + 1, j, v)
        }
        L[v] = b + 0.5 * vl(b - a, c - b)
        Q[v] = c - 0.5 * vl(c - b, d - c)
      }
      hllc(L[0], L[1], L[2], L[3], L[4], Q[0], Q[1], Q[2], Q[3], Q[4])
      if (i > 0 && i < nx) {
        const o = (j * nx + i) * NV
        const mu = (0.5 * (w[o] + w[o - NV]) * nuT(i * dx)) / dx
        const du = w[o + U] - w[o - NV + U], dv = w[o + V] - w[o - NV + V]
        F[1] -= mu * du
        F[2] -= mu * dv
        F[3] -= mu * (du * 0.5 * (w[o + U] + w[o - NV + U]) + (G / (G - 1) / 0.8) * (w[o + P] / w[o] - w[o - NV + P] / w[o - NV]))
        F[4] -= (mu / 0.8) * (w[o + Z] - w[o - NV + Z])
      }
      const k = 1 / dx
      for (let v = 0; v < NV; v++) {
        if (i > 0) R[(j * nx + i - 1) * NV + v] -= F[v] * k
        if (i < nx) R[(j * nx + i) * NV + v] += F[v] * k
      }
    }
  for (let j = 1; j <= nr; j++) {
    for (let i = 0; i < nx; i++) {
      for (let v = 0; v < NV; v++) {
        let a, b, c, d
        if (j >= 2 && j < nr - 1) {
          const o = (j * nx + i) * NV + v, s = nx * NV
          a = w[o - 2 * s]; b = w[o - s]; c = w[o]; d = w[o + s]
        } else { a = get(i, j - 2, v); b = get(i, j - 1, v); c = get(i, j, v); d = get(i, j + 1, v) }
        L[v] = b + 0.5 * vl(b - a, c - b)
        Q[v] = c - 0.5 * vl(c - b, d - c)
      }
      hllc(L[0], L[2], L[1], L[3], L[4], Q[0], Q[2], Q[1], Q[3], Q[4])
      const m0 = F[0], mx = F[2]
      let mr = F[1], fx = mx, fe = F[3], fz = F[4]
      if (j < nr) {
        // turbulent shear stress, heat and exhaust across the face
        const o = (j * nx + i) * NV, s = nx * NV
        const h = rc[j] - rc[j - 1]
        const du = (w[o + U] - w[o - s + U]) / h
        const mu = 0.5 * (w[o] + w[o - s]) * nuT((i + 0.5) * dx)
        const T1 = w[o + P] / w[o], T0 = w[o - s + P] / w[o - s]
        const uf = 0.5 * (w[o + U] + w[o - s + U])
        fx -= mu * du
        mr -= mu * ((w[o + V] - w[o - s + V]) / h)
        fe -= mu * du * uf + (mu / 0.8) * (G / (G - 1)) * ((T1 - T0) / h)
        fz -= (mu / 0.8) * ((w[o + Z] - w[o - s + Z]) / h)
      }
      const A = rf[j]
      const flux = [m0, fx, mr, fe, fz]
      const vi = 1 / (rc[j - 1] * (rf[j] - rf[j - 1]))
      for (let v = 0; v < NV; v++) R[((j - 1) * nx + i) * NV + v] -= flux[v] * A * vi
      if (j < nr) {
        const vo = 1 / (rc[j] * (rf[j + 1] - rf[j]))
        for (let v = 0; v < NV; v++) R[(j * nx + i) * NV + v] += flux[v] * A * vo
      }
    }
  }
  // the pressure term of the radial momentum equation in cylindrical coordinates
  for (let j = 0; j < nr; j++) for (let i = 0; i < nx; i++) R[(j * nx + i) * NV + V] += w[(j * nx + i) * NV + P] / rc[j]
}

function advance(g, w, iters, label) {
  const { nx, nr, dx, rf } = g
  const n = nx * nr
  const R = new Float64Array(n * NV), q0 = new Float64Array(n * NV), q = new Float64Array(n * NV), dt = new Float64Array(n)
  const avg = new Float64Array(n * NV)
  const nAvg = Math.floor(iters * 0.3)
  const toCons = (o, d) => {
    const r = w[o], u = w[o + 1], v = w[o + 2]
    d[o] = r; d[o + 1] = r * u; d[o + 2] = r * v; d[o + 3] = w[o + 3] / (G - 1) + 0.5 * r * (u * u + v * v); d[o + 4] = r * w[o + 4]
  }
  const toPrim = (o) => {
    const r = Math.max(q[o], 0.01), u = q[o + 1] / r, v = q[o + 2] / r
    w[o] = r; w[o + 1] = u; w[o + 2] = v
    w[o + 3] = Math.max((G - 1) * (q[o + 3] - 0.5 * r * (u * u + v * v)), 0.02)
    w[o + 4] = Math.min(1, Math.max(0, q[o + 4] / r))
  }
  const t0 = Date.now()
  for (let it = 0; it < iters; it++) {
    for (let j = 0; j < nr; j++)
      for (let i = 0; i < nx; i++) {
        const c = j * nx + i, o = c * NV
        const a = Math.sqrt((G * w[o + P]) / w[o])
        const h = rf[j + 1] - rf[j]
        const nu = nuT((i + 0.5) * dx)
        dt[c] = 0.42 / ((Math.abs(w[o + U]) + a) / dx + (Math.abs(w[o + V]) + a) / h + 2.5 * nu * (1 / (h * h) + 1 / (dx * dx)))
        toCons(o, q0)
      }
    let res = 0
    residual(g, w, R)
    for (let c = 0; c < n; c++) {
      const o = c * NV
      for (let v = 0; v < NV; v++) q[o + v] = q0[o + v] + dt[c] * R[o + v]
      res += Math.abs(dt[c] * R[o])
      toPrim(o)
    }
    residual(g, w, R)
    for (let c = 0; c < n; c++) {
      const o = c * NV
      for (let v = 0; v < NV; v++) q[o + v] = 0.5 * (q0[o + v] + q[o + v] + dt[c] * R[o + v])
      toPrim(o)
    }
    if (it >= iters - nAvg) for (let k = 0; k < avg.length; k++) avg[k] += w[k] / nAvg
    if (it % 1000 === 0) console.log(`${label} ${it}/${iters} residual ${(res / n).toExponential(2)} ${((Date.now() - t0) / 1000).toFixed(0)}s`)
  }
  return avg
}

if (!isMainThread) {
  const label = `p ${EXIT.p}`
  const coarse = grid(18)
  let g = coarse
  let w = advance(coarse, init(coarse), quick ? 2200 : 5000, `${label} coarse`)
  if (!quick) {
    g = grid(32)
    w = advance(g, init(g, { g: coarse, w }), 3500, `${label} fine`)
  }
  parentPort.postMessage({ g, w })
} else await main()

/* ---------------------------------------------------------------- output */

async function main() {
  const solved = new Array(STATES.length)
  let next = 0
  const lane = async () => {
    while (next < STATES.length) {
      const i = next++
      solved[i] = await new Promise((ok, bad) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { args, p: STATES[i] } })
        worker.once("message", ok)
        worker.once("error", bad)
      })
    }
  }
  await Promise.all(Array.from({ length: Math.min(availableParallelism(), STATES.length) }, lane))

  const sampler = ({ g, w }) => (x, r, f) => {
    const fi = Math.min(g.nx - 1.001, Math.max(0, x / g.dx - 0.5))
    let j = 0
    while (j < g.nr - 2 && g.rc[j + 1] < r) j++
    const fr = Math.min(1, Math.max(0, (r - g.rc[j]) / (g.rc[j + 1] - g.rc[j])))
    const i = Math.floor(fi), fx = fi - i
    const at = (jj, ii) => f(w, (jj * g.nx + ii) * NV)
    return (at(j, i) * (1 - fx) + at(j, i + 1) * fx) * (1 - fr) + (at(j + 1, i) * (1 - fx) + at(j + 1, i + 1) * fx) * fr
  }
  const pressure = (w, o) => w[o + P]

  // How long each state's shock cells are: where its first pressure peak on
  // the axis sits. States are stored stretched so those line up (`warp`);
  // blending two of them then moves the diamonds instead of cross-fading them.
  const firstPeak = solved.map((s) => {
    const at = sampler(s)
    // down the expansion to its lowest point, then up to the peak behind the shock
    let x = 0.1
    while (x < 5 && at(x + 0.05, 0.02, pressure) <= at(x, 0.02, pressure) + 1e-4) x += 0.01
    let best = 0, x1 = x
    for (; x < 5; x += 0.01) {
      const p = at(x, 0.02, pressure)
      if (p > best) { best = p; x1 = x } else if (p < best * 0.85) break
    }
    return x1
  })
  const ref = firstPeak[5]
  const stretch = firstPeak.map((x) => x / ref)
  console.log("first diamond at", firstPeak.map((x) => x.toFixed(2)).join(" "))

  const half = (() => {
    const f = new Float32Array(1), u = new Uint32Array(f.buffer)
    return (x) => {
      f[0] = x
      const b = u[0], s = (b >>> 16) & 0x8000, e = ((b >>> 23) & 255) - 112, m = (b >>> 13) & 0x3ff
      // 9 bits of mantissa are plenty, and pack smaller
      return e <= 0 ? s : s | (e << 10) | (m & 0x3fe)
    }
  })()
  // Pressure, temperature, exhaust fraction, one volume each (x, r, state).
  // Rows are stored as differences and the two bytes of each value apart, which
  // gzips to a fraction. The states' (pressure, stretch) come first, as float32.
  const channels = [pressure, (w, o) => w[o + P] / w[o], (w, o) => w[o + Z]]
  const S = STATES.length
  const N = OUT_W * OUT_H * S
  const head = new Uint8Array(new Float32Array(STATES.flatMap((p, i) => [p, stretch[i]])).buffer)
  const bytes = new Uint8Array(head.length + N * 6)
  bytes.set(head)
  solved.forEach((state, si) => {
    const at = sampler(state)
    // x at each stored column: invert xi = x + (1 / stretch - 1) x exp(-x / 7), as the shader warps it
    const xs = Array.from({ length: OUT_W }, (_, i) => {
      const xi = ((i + 0.5) / OUT_W) * LX
      let lo = 0, hi = 2 * LX
      for (let k = 0; k < 50; k++) {
        const x = (lo + hi) / 2
        if (x + (1 / stretch[si] - 1) * x * Math.exp(-x / 7) < xi) lo = x
        else hi = x
      }
      return lo
    })
    channels.forEach((f, c) => {
      for (let j = 0; j < OUT_H; j++) {
        let prev = 0
        for (let i = 0; i < OUT_W; i++) {
          const h = half(at(xs[i], ((j + 0.5) / OUT_H) * OUT_R, f))
          const d = (h - prev) & 0xffff
          prev = h
          const k = c * N + (si * OUT_H + j) * OUT_W + i
          bytes[head.length + k] = d & 255
          bytes[head.length + N * 3 + k] = d >> 8
        }
      }
    })
  })
  const out = outArg ?? fileURLToPath(new URL("../public/sims/plume.bin", import.meta.url))
  const gz = gzipSync(bytes, { level: 9 })
  writeFileSync(out, gz)
  console.log(`${out}: ${(gz.length / 1024).toFixed(0)} KB (${OUT_W}x${OUT_H}x${S}, x 0..${LX}, r 0..${OUT_R})`)
}
