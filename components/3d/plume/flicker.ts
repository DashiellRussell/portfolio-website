/** How hard the engine is burning now (0 out, 1 full): the renderer sets it, everything the plume lights or shakes reads it. */
export const plumeLevel = { value: 1 }

/** The burn's unsteadiness, shared with everything the plume lights. `t` in seconds. */
export function plumeFlicker(t: number) {
  return 1 + 0.05 * Math.sin(t * 31.7 + 1.3 * Math.sin(t * 7.1)) + 0.045 * Math.sin(t * 17.3 + 2 * Math.sin(t * 3.7)) + 0.03 * Math.sin(t * 5.9)
}

/**
 * The shake of a running engine, as a camera bolted to the pad sees it: a fast,
 * irregular buzz with the odd harder knock, in px at a 1440 px wide panel. Shared
 * by the plume's canvas and the pad's, so the whole shot moves as one.
 */
export function plumeShake(t: number): [number, number] {
  const level = Math.min(1.3, plumeLevel.value)
  const knock = level * (0.55 + 0.45 * Math.sin(t * 2.3 + 1.7 * Math.sin(t * 0.9)) ** 2)
  const x = Math.sin(t * 71.3) + 0.8 * Math.sin(t * 113.9 + 1.1) + 0.7 * Math.sin(t * 43.1 + 2 * Math.sin(t * 5.3))
  const y = Math.sin(t * 83.7 + 0.6) + 0.8 * Math.sin(t * 127.1) + 0.7 * Math.sin(t * 37.9 + 2 * Math.sin(t * 4.1))
  return [x * 0.42 * knock, y * 0.7 * knock]
}

/** People who ask for less motion get no shake and a calmer flame. */
export const calmMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
