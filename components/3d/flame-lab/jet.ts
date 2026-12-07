// The engine's exit state for the flame lab's prototype A, and what follows
// from it. Pure maths, no GPU: the lab's controls import it directly.

/** Shock window (A): 2 x 0.8 units, cells a little longer than tall. */
export const AX = 192
export const AY = 96
export const ADX = 2.0 / AX
export const ADY = 0.8 / AY
export const GAMMA = 1.3
/** The base plate around the exit (BASE_R in the shaders) bounds the exit radius. */
export const BASE_R = 0.18

/** The engine's exit state (A), in units of the ambient air: settable live. */
export interface JetParams {
  /** Exit Mach number. */
  mach: number
  /** Exit pressure / ambient: above 1 underexpanded (the plume balloons), below 1 overexpanded (it pinches). */
  pressure: number
  /** Exit temperature / ambient. */
  temp: number
  /** Exit radius, domain units (the view is 1.25 tall). */
  radius: number
}

export const JET_DEFAULT: JetParams = { mach: 2.05, pressure: 1.3, temp: 6, radius: 0.08 }
export const JET_RANGE: Record<keyof JetParams, readonly [number, number]> = {
  mach: [1.2, 3.0],
  pressure: [0.5, 4.0],
  temp: [3, 9],
  radius: [0.04, 0.12],
}

export interface JetInfo {
  /** Fully expanded Mach number: what the jet settles at once its pressure matches the air's. */
  mj: number
  /** Shock-cell length (Prandtl-Pack, L = 1.306 D sqrt(Mj^2 - 1)), domain units. */
  cellL: number
  /** Shock cells that fit in the shock window before it hands over to the plume. */
  cells: number
}

/** Where the shock window hands over to the gas plume (emit.wgsl's seam), domain units. */
export const SEAM: [number, number] = [1.65, 1.95]

/**
 * What follows from an exit state: the fully expanded jet (isentropic), the
 * fastest signals along and across it (so the time step stays stable whatever
 * the sliders say), and the solver time per wall second that keeps the plume
 * moving at the same speed on screen (~4 domain units/s), so the cost per
 * frame stays about the same too.
 */
export function jetDerived(j: JetParams) {
  const g1 = (GAMMA - 1) / 2
  const c = Math.sqrt(GAMMA * j.temp)
  const u = j.mach * c
  const t0 = j.temp * (1 + g1 * j.mach * j.mach)
  const p0 = j.pressure * Math.pow(1 + g1 * j.mach * j.mach, GAMMA / (GAMMA - 1))
  const mj = Math.sqrt(Math.max(0, (Math.pow(p0, (GAMMA - 1) / GAMMA) - 1) / g1))
  const tj = t0 / (1 + g1 * mj * mj)
  const cj = Math.sqrt(GAMMA * tj)
  const uj = mj * cj
  const smaxX = 1.3 * Math.max(u + c, uj + cj)
  const smaxY = c * (1 + 0.4 * Math.max(j.pressure, 1 / j.pressure))
  const dt = 0.6 / (smaxX / ADX + smaxY / ADY)
  const aSpeed = 4 / Math.max(uj, u)
  const cellL = 1.306 * 2 * j.radius * Math.sqrt(Math.max(mj * mj - 1, 0.05))
  const info: JetInfo = { mj, cellL, cells: SEAM[0] / cellL }
  return { exitU: u, dt, aSpeed, info }
}

export function clampJet(j: JetParams): JetParams {
  const c = (k: keyof JetParams) => Math.min(JET_RANGE[k][1], Math.max(JET_RANGE[k][0], j[k]))
  return { mach: c("mach"), pressure: c("pressure"), temp: c("temp"), radius: Math.min(c("radius"), BASE_R - 0.03) }
}
