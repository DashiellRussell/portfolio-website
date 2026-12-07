/**
 * Blackbody radiance -> linear sRGB, as a lookup table over temperature.
 *
 * Planck's law integrated against the CIE 1931 colour-matching functions
 * (Wyman, Sloan & Shirley's multi-lobe Gaussian fit, JCGT 2013), then XYZ ->
 * linear sRGB. Absolute, not normalised per temperature: radiance climbs
 * steeply with temperature (about 9x from 2000 K to 2400 K in the green), which
 * is what makes the hot gas behind a shock stand out. Scaled so 2000 K has
 * luminance 1.
 */

export const LUT_N = 256
export const LUT_T0 = 500
export const LUT_T1 = 4500

function lobe(l: number, mu: number, s1: number, s2: number) {
  const t = (l - mu) / (l < mu ? s1 : s2)
  return Math.exp(-0.5 * t * t)
}

function cmf(l: number): [number, number, number] {
  const x = 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2)
  const y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1)
  const z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8)
  return [x, y, z]
}

function planck(lnm: number, T: number) {
  const l = lnm * 1e-9
  const h = 6.62607015e-34
  const c = 2.99792458e8
  const k = 1.380649e-23
  return (2 * h * c * c) / (l ** 5 * (Math.exp((h * c) / (l * k * T)) - 1))
}

function xyz(T: number): [number, number, number] {
  let X = 0
  let Y = 0
  let Z = 0
  for (let l = 380; l <= 780; l += 5) {
    const b = planck(l, T)
    const [x, y, z] = cmf(l)
    X += b * x
    Y += b * y
    Z += b * z
  }
  return [X, Y, Z]
}

/** RGBA float32 rows (alpha unused), LUT_N of them from LUT_T0 to LUT_T1 K. */
export function blackbodyLut(): Float32Array<ArrayBuffer> {
  const norm = 1 / xyz(2000)[1]
  const out = new Float32Array(LUT_N * 4)
  for (let i = 0; i < LUT_N; i++) {
    const T = LUT_T0 + ((LUT_T1 - LUT_T0) * i) / (LUT_N - 1)
    const [X, Y, Z] = xyz(T).map((v) => v * norm)
    out[4 * i] = Math.max(0, 3.2406 * X - 1.5372 * Y - 0.4986 * Z)
    out[4 * i + 1] = Math.max(0, -0.9689 * X + 1.8758 * Y + 0.0415 * Z)
    out[4 * i + 2] = Math.max(0, 0.0557 * X - 0.204 * Y + 1.057 * Z)
    out[4 * i + 3] = 1
  }
  return out
}
