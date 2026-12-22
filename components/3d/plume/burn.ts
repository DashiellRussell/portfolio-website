import { calmMotion } from "./flicker"

/**
 * What the engine is doing, moment to moment: throttle, gas flow, and which
 * way the nozzle points. Pure logic; the renderer turns it into a picture.
 *
 * Gas that has left the nozzle keeps the pressure and heading it left with, so
 * the plume at any point shows the engine as it was when that gas came out.
 * `along()` gives that history as a table over distance: thrust changes run
 * down the jet, the shock cells re-forming as they pass, and a gimballed plume
 * bends like water from a moving hose.
 */

export const HISTORY = 64
/** Distance the table covers, exit diameters. */
export const REACH = 16
/** How fast changes travel, exit diameters a second: just slow enough to see them run down the jet, fast enough that the jet stays a straight, stiff column. */
const SPEED = 60
/** The gimbal's pivot, upstream of the exit plane. */
export const PIVOT = 2.45

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
const ease = (x: number) => { const k = clamp(x, 0, 1); return k * k * (3 - 2 * k) }

type Sample = { t: number; throttle: number; flow: number; angle: number }

export function createBurn(opts: { maxUp: number; maxDown: number }) {
  const calm = calmMotion()
  let t = 0
  /** Seconds since ignition; negative while shut down before a relight, -Infinity until told to light. */
  let burn = -Infinity
  let onLight: (() => void) | null = null
  let throttle = 0, flow = 0, angle = 0, spin = 0
  let aim: number | null = null
  let aimAt = -10
  let past: Sample[] = []

  function step(dt: number) {
    t += dt
    const was = burn
    burn += dt
    if (was < 0 && burn >= 0) {
      onLight?.()
      onLight = null
    }

    // Ignition: gas at once and a little over pressure, then settling. The
    // lowest settings are skipped: there the whole jet sits behind one flat
    // shock and glows solid white. The diamonds come in through `form`.
    let want = 0, gas = 0
    if (burn >= 0) {
      gas = ease(burn / 0.05)
      want = 0.42 + 0.14 * (1 - ease((burn - 0.15) / 1.3))
      // Then the throttle wanders, as on a throttling test, on top of the
      // burn's own roughness. It stays below the setting where the exhaust
      // matches the air's pressure (about 0.7): shocks vanish there.
      const run = ease((burn - 1.7) / 1.5) * (calm ? 0.35 : 1)
      want += run * (0.12 * Math.sin(t * 0.83 + 1.2 * Math.sin(t * 0.31)) + 0.06 * Math.sin(t * 2.07 + 1))
      if (!calm) want += gas * (0.018 * Math.sin(t * 13.1 + 2 * Math.sin(t * 3.3)) + 0.014 * Math.sin(t * 29.7))
    }
    // (lit from cold there is no old pressure to ease away from)
    if (was < 0 && burn >= 0) throttle = want
    throttle += (clamp(want, 0, 1) - throttle) * (1 - Math.exp(-dt * (burn < 0 ? 3 : 16)))
    flow += (gas - flow) * (1 - Math.exp(-dt * (gas > flow ? 60 : 9)))

    // the gimbal: toward the pointer when there is one, else a slow test pattern
    const idle = ease((t - aimAt - 2.5) / 2)
    const pattern = 0.017 * Math.sin(t * 0.55) + 0.006 * Math.sin(t * 1.3 + 0.8)
    let to = pattern * ease((burn - 2.4) / 1.5) * (calm ? 0.3 : 1)
    if (aim !== null) to = aim * (1 - idle) + to * idle
    to = clamp(to, -opts.maxDown, opts.maxUp)
    // an actuator: critically damped, a limited slew
    spin += ((to - angle) * 36 - spin * 12) * dt
    angle += spin * dt
    const buzz = calm ? 0 : flow * (0.0011 * Math.sin(t * 87) + 0.0008 * Math.sin(t * 131 + 1))

    past.push({ t, throttle, flow, angle: angle + buzz })
    const cut = t - REACH / SPEED - 0.1
    let k = 0
    while (k < past.length - 2 && past[k + 1].t < cut) k++
    if (k) past = past.slice(k)
  }

  return {
    step,
    /** Points the nozzle (radians, + is up the screen), or lets go. */
    steer(a: number | null) {
      aim = a
      if (a !== null) aimAt = t
    },
    /** Lights the engine, if it is out and waiting. */
    light() {
      if (burn === -Infinity) burn = -1e-6
    },
    /** Out at once, with no gas left in the air, until `light()`. */
    douse() {
      burn = -Infinity
      throttle = flow = 0
      past = []
    },
    /** Shuts down and lights again; `then` runs in the dark between. */
    relight(then: () => void) {
      // already on the way down: just take the newer choice
      onLight = then
      if (burn >= 0) burn = -0.55
    },
    /** Straight to a steady burn, for stills. */
    settle() {
      this.light()
      for (let i = 0; i < 260; i++) step(1 / 60)
    },
    /**
     * Start-up along the jet, in distance downstream: how far the first gas has
     * got, and how far out the shock cells have settled. The diamonds sharpen
     * one after another from the nozzle, each needing the one before it.
     */
    start: () => (burn < 0 ? { head: 1e3, form: 1e3 } : { head: burn * SPEED - 1, form: Math.max(0, burn - 0.18) * 9 }),
    now: () => ({ throttle, flow, angle: past.length ? past[past.length - 1].angle : 0, burn }),
    /** RGBA per column: throttle, gas flow, the jet's sideways offset and its slope. */
    along(out: Float32Array) {
      let k = past.length - 1
      for (let i = 0; i < HISTORY; i++) {
        const x = ((i + 0.5) / HISTORY) * REACH
        const at = t - x / SPEED
        while (k > 0 && past[k].t > at) k--
        const a = past[k], b = past[Math.min(k + 1, past.length - 1)]
        if (!a) return
        const f = b.t > a.t ? clamp((at - a.t) / (b.t - a.t), 0, 1) : 0
        const mix = (p: number, q: number) => p + (q - p) * f
        // before the first sample there was no gas
        const none = at < a.t
        out[i * 4] = none ? 0 : mix(a.throttle, b.throttle)
        out[i * 4 + 1] = none ? 0 : mix(a.flow, b.flow)
        out[i * 4 + 2] = Math.tan(mix(a.angle, b.angle)) * (x + PIVOT)
      }
      const dx = REACH / HISTORY
      for (let i = 0; i < HISTORY; i++) {
        const p = Math.max(0, i - 1), n = Math.min(HISTORY - 1, i + 1)
        out[i * 4 + 3] = (out[n * 4 + 2] - out[p * 4 + 2]) / ((n - p) * dx)
      }
    },
  }
}
