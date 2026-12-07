/**
 * Flame lab: two prototypes of a rebuilt rocket-engine flame, side by side
 * on one canvas, to compare on real GPUs before choosing one for the site.
 *
 *  A  real physics near the nozzle: a planar 2D compressible Euler solver
 *     (MUSCL + HLLC, SSP-RK2) over a small window behind the exit, where the
 *     shock diamonds live, feeding a cheap gas solver for the long plume.
 *     The diamonds are the solver's own shocks.
 *  B  game-VFX: one planar low-Mach gas solver for the whole flame (Stable
 *     Fluids: MacCormack advection, Jacobi pressure, vorticity confinement,
 *     afterburning), with the diamonds drawn on the flow's material
 *     coordinates at the Prandtl-Pack spacing, so they bend and break with it.
 *
 * Both are planar, so the pointer disturbs one side only, and both share the
 * renderer: blackbody emission per propellant (blackbody.ts, emit.wgsl),
 * physically based bloom and the AgX tone curve (final.wgsl).
 */
import {
  compute,
  effect,
  frame,
  init,
  sampler,
  storage,
  surface,
  target,
  texture,
  uniforms,
  type Compute,
  type Gpu,
  type StorageBuffer,
  type Target,
} from "vgpu"

import advectShader from "./gas-advect.wgsl"
import correctShader from "./gas-correct.wgsl"
import sourceShader from "./gas-source.wgsl"
import curlShader from "./gas-curl.wgsl"
import confineShader from "./gas-confine.wgsl"
import divShader from "./gas-div.wgsl"
import sorShader from "./gas-sor.wgsl"
import projectShader from "./gas-project.wgsl"
import cfdStepShader from "./cfd-step.wgsl"
import cfdInitShader from "./cfd-init.wgsl"
import emitShader from "./emit.wgsl"
import depthAxisShader from "./depth-axis.wgsl"
import depthShader from "./depth.wgsl"
import sceneShader from "./scene.wgsl"
import bloomDownShader from "./bloom-down.wgsl"
import bloomUpShader from "./bloom-up.wgsl"
import finalShader from "./final.wgsl"
import { blackbodyLut } from "./blackbody"
import { qualityState, subscribeQuality } from "../quality/store"
import { AX, AY, ADX, ADY, SEAM, JET_DEFAULT, clampJet, jetDerived, type JetInfo, type JetParams } from "./jet"

export type { JetInfo, JetParams }

export type Proto = "A" | "B"
export type Preset = "kerolox" | "methalox" | "hydrolox"

export interface FlameLabStats {
  /** Presented frames per second, over the last second. */
  fps: number
  /** Main-thread time to encode a frame, ms (median of the last 60). */
  encodeMs: number
  /** Compressible solver steps last frame (A), gas solver substeps. */
  cfdSteps: number
  gasSteps: number
  /** Cell updates per second the solvers asked for, millions. */
  mcells: number
}

export interface FlameLab {
  setProto(p: Proto): void
  setPreset(p: Preset): void
  /** Changes A's exit state (any subset), live; returns what follows from it. */
  setJet(p: Partial<JetParams>): JetInfo
  jet(): { params: JetParams; info: JetInfo }
  /** Pauses (false) or resumes the simulation and drawing, e.g. off screen. */
  setActive(on: boolean): void
  preset(): Preset
  /** Pointer in canvas CSS px, or null when it leaves. */
  pointer(at: { x: number; y: number } | null): void
  stats(): FlameLabStats
  debug: {
    /** Advance `frames` frames of 1/60 s without drawing. */
    run(frames: number): void
    /** Draws one frame offscreen and returns its pixels (the canvas format's channel order). */
    /** Overrides the preset's look (exposure, gamma, power, sat, bloom...), for tuning. */
    look(o: Record<string, number>): void
    snapshot(): Promise<{ pixels: Uint8Array; size: readonly [number, number]; format: string }>
    /** The pointer probe in domain units, for headless checks. */
    probe(pos: [number, number] | null, vel?: [number, number]): void
    /** The near-field state (A), conserved, row-major AX x AY. */
    near(): Promise<Float32Array>
    /** The gas fields: velocity and (T, fuel, soot, -), row-major GX x GY. */
    gas(): Promise<{ vel: Float32Array; sa: Float32Array }>
  }
  dispose(): void
}

/* ------------------------------------------------------------ geometry */

/** Gas grid: the whole plume, 3 x 1.25 domain units behind the nozzle exit. */
const GX = 288
const GY = 120
const GH = 3 / GX
/** Radiance texels per gas cell. */
const EMIT_UP = 2
/**
 * Kelvin per unit of the shock solver's temperature above ambient: 300 keeps
 * it ambient-scaled (exit gas ~1800 K). Hotter scales wash the flame toward
 * cream: in blackbody light a given temperature step changes brightness more
 * the cooler the gas, so the diamonds stand out most around 1500-2000 K.
 */
const A_K_PER_T = 300

/** Exit speed (B), domain units per second. */
const JET_U = 5
/** Gas substeps per frame (even), and red-black SOR sweeps of the pressure per substep. */
const GAS_SUBSTEPS = 2
const SOR_SWEEPS = 30
const SOR_SWEEPS_LITE = 16
const SOR_OMEGA = 1.85
/** The view: from the chamber's back (-0.56) to the end of the gas grid. */
const VIEW_X0 = -0.56
const VIEW_W = 3 - VIEW_X0
const VIEW_H = GY * GH
/** Pointer probe radius and fastest push, domain units (per second). */
const PROBE_R = 0.06
const PROBE_VMAX = 6

interface PresetLook {
  gasE: number
  sootE: number
  baseSoot: number
  bandK: number
  band: [number, number, number]
  exposure: number
  diamondK: number
  glow: [number, number, number]
  /** Power of the gas density on the thermal glow: above 1 the glow gathers behind the shocks, where the gas is squeezed, and leaves the expanded gas to the band colour. */
  shockPow: number
  /** Contrast: a power on the exposed radiance before the tone curve (above 1 widens the gap between hot and cool gas). */
  gamma: number
  /** AgX look: contrast power and saturation (final.wgsl). */
  power: number
  sat: number
}

/** Emissivities per propellant; see emit.wgsl. */
const PRESETS: Record<Preset, PresetLook> = {
  kerolox: { gasE: 0.3, sootE: 1.4, baseSoot: 0.5, bandK: 0, band: [0, 0, 0], exposure: 5, diamondK: 700, glow: [1.0, 0.45, 0.12], shockPow: 1, gamma: 1.15, power: 1.12, sat: 1.0 },
  methalox: { gasE: 1.6, sootE: 0.12, baseSoot: 0.04, bandK: 0.6, band: [0.22, 0.42, 1.0], exposure: 5, diamondK: 900, glow: [0.6, 0.55, 0.8], shockPow: 3.5, gamma: 1.2, power: 1.1, sat: 1.45 },
  hydrolox: { gasE: 0.06, sootE: 0, baseSoot: 0, bandK: 0.4, band: [0.7, 0.42, 1.0], exposure: 5, diamondK: 1100, glow: [0.6, 0.45, 0.7], shockPow: 2, gamma: 1.2, power: 1.1, sat: 1.2 },
}

/** Exit radius (B), and its shock-cell spacing (Prandtl-Pack) for the procedural diamonds. */
const JET_R = 0.08
const CELL_L = 1.306 * 2 * JET_R * Math.sqrt(2.2 * 2.2 - 1)

/* ----------------------------------------------------------------- lab */

export interface FlameLabOptions {
  proto?: Proto
  preset?: Preset
  jet?: Partial<JetParams>
  /**
   * Pin the nozzle exit instead of fitting the whole view: its x as a fraction
   * of the canvas width (centred vertically), and the canvas width in domain
   * units. For the site's card, where other layers line up with the engine.
   * With `vertical`: the exit's distance from the top in canvas widths
   * (centred horizontally, so the engine's place doesn't depend on the
   * card's height), and the canvas width in domain units across the jet.
   */
  anchor?: { exitX: number; unitsPerWidth: number }
  /** Portrait: the engine at the top firing down the canvas (phones). */
  vertical?: boolean
  /**
   * Lighter for phones: the canvas at 1x and fewer pressure sweeps (the gas
   * is a little less incompressible). Also taken when the site's render
   * quality is Low.
   */
  lite?: boolean
  /** Draw on a transparent canvas (premultiplied: the flame over whatever is behind it). */
  transparent?: boolean
}

export async function startFlameLab(canvas: HTMLCanvasElement, opts: FlameLabOptions = {}): Promise<FlameLab> {
  const gpu: Gpu = await init({ powerPreference: "high-performance" })
  gpu.onError((e) => {
    const err = e as { code?: string; message?: string; detail?: unknown }
    console.error("[flame-lab]", err.code, err.message, err.detail ?? "")
  })
  let proto: Proto = opts.proto ?? "A"
  let preset: Preset = opts.preset ?? "kerolox"
  let jet: JetParams = clampJet({ ...JET_DEFAULT, ...opts.jet })
  let jd = jetDerived(jet)
  let lookOverride: Partial<PresetLook & { bloom: number; flicker: number; peak: number; frost: number; mist: number }> = {}
  let disposed = false

  const linear = sampler(gpu, { minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" })
  let lite = !!opts.lite || qualityState().effective === "low"
  const sorSweeps = () => (lite ? SOR_SWEEPS_LITE : SOR_SWEEPS)
  const vertical = !!opts.vertical
  // the site going Low mid-visit lightens the solver (the canvas keeps its resolution)
  const offQuality = subscribeQuality((q) => void (lite ||= q.effective === "low"))
  const view = surface(gpu, canvas, { dpr: Math.min(window.devicePixelRatio || 1, lite ? 1 : 1.5), alphaMode: opts.transparent ? "premultiplied" : "opaque" })

  /* ---------------------------------------------------- solver buffers */

  const gasGrid = uniforms(gpu, { n: [GX, GY], h: GH, dt: 1 / 60 / GAS_SUBSTEPS })
  const cfdValues = () => ({ n: [AX, AY], d: [ADX, ADY], dt: jd.dt, jetR: jet.radius, jetM: jet.mach, jetP: jet.pressure, jetT: jet.temp })
  const cfdGrid = uniforms(gpu, cfdValues())
  const probeGas = uniforms(gpu, { pos: [0, 0], vel: [0, 0], radius: PROBE_R, strength: 0 })
  const probeCfd = uniforms(gpu, { pos: [0, 0], vel: [0, 0], radius: PROBE_R, strength: 0 })

  const cells = GX * GY
  const vec4s = (n: number) => storage(gpu, n * 16)
  const vel = [vec4s(cells), vec4s(cells)] as const
  const sa = [vec4s(cells), vec4s(cells)] as const
  const sb = [vec4s(cells), vec4s(cells)] as const
  const hat = vec4s(3 * cells)
  const curl = storage(gpu, cells * 4)
  const div = storage(gpu, cells * 4)
  const pres = storage(gpu, cells * 4)
  // the near-field state: two buffers the steps alternate between, plus the
  // RK2 stage in between (so no buffer is read and written in one dispatch)
  const near = [vec4s(AX * AY), vec4s(AX * AY)] as const
  const nearStage = vec4s(AX * AY)
  const lut = storage(gpu, 256 * 16, "read")
  lut.write(blackbodyLut())

  const srcValues = () => ({
    mode: proto === "A" ? 1 : 0,
    jetU: JET_U,
    jetR: proto === "A" ? jet.radius : JET_R,
    jetT: 1.5,
    burn: 5,
    heat: 0.9,
    soot: 1.6,
    cool: 1.1,
    coreDecay: 0.7,
    damp: 0.25,
    buoy: 0.12,
    aSpeed: jd.aSpeed,
    tAmb: A_K_PER_T / 1000,
    fuelK: 0.2,
    stiff: 12,
  })
  const boundValues = () => (proto === "A" ? { inflowR: jet.radius, inflowU: jd.exitU * jd.aSpeed } : { inflowR: JET_R, inflowU: JET_U })

  /* -------------------------------------------------------- gas kernels */

  const gasGroups: [number, number] = [Math.ceil(GX / 16), Math.ceil(GY / 8)]
  const mk = (shader: Parameters<typeof compute>[1], label: string, set: Record<string, unknown>): Compute =>
    compute(gpu, shader, { label: `flame.${label}`, set: set as never })
  const parity = [0, 1] as const
  const advect = parity.map((k) => mk(advectShader, "advect", { gas: gasGrid, vel: vel[k], sa: sa[k], sb: sb[k], hat }))
  const correct = parity.map((k) =>
    mk(correctShader, "correct", { gas: gasGrid, vel: vel[k], sa: sa[k], sb: sb[k], hat, velOut: vel[1 - k], saOut: sa[1 - k], sbOut: sb[1 - k] })
  )
  // after correct[k] the newest fields are in [1 - k]
  const source = parity.map((k) =>
    mk(sourceShader, "source", { gas: gasGrid, src: srcValues(), probe: probeGas, cfd: cfdGrid, vel: vel[1 - k], sa: sa[1 - k], sb: sb[1 - k], near: near[0] })
  )
  const curlK = parity.map((k) => mk(curlShader, "curl", { gas: gasGrid, vel: vel[1 - k], curl }))
  const confine = parity.map((k) => mk(confineShader, "confine", { gas: gasGrid, confine: { eps: 1.0 }, curl, vel: vel[1 - k] }))
  const divK = parity.map((k) => mk(divShader, "div", { gas: gasGrid, bound: boundValues(), vel: vel[1 - k], div }))
  const sor = parity.map((color) => mk(sorShader, "sor", { gas: gasGrid, sweep: { color, omega: SOR_OMEGA }, div, pres }))
  const sorGroups: [number, number] = [Math.ceil(GX / 2 / 16), Math.ceil(GY / 8)]
  const project = parity.map((k) => mk(projectShader, "project", { gas: gasGrid, pres, vel: vel[1 - k] }))

  /* -------------------------------------------------------- cfd kernels */

  const cfdGroups: [number, number] = [Math.ceil(AX / 16), Math.ceil(AY / 8)]
  // step k: near[k] -> stage -> near[1 - k]
  const cfdStage1 = parity.map((k) =>
    mk(cfdStepShader, "cfd1", { cfd: cfdGrid, stage: { a: 0, b: 1 }, probe: probeCfd, base: near[k], src: near[k], dst: nearStage })
  )
  const cfdStage2 = parity.map((k) =>
    mk(cfdStepShader, "cfd2", { cfd: cfdGrid, stage: { a: 0.5, b: 0.5 }, probe: probeCfd, base: near[k], src: nearStage, dst: near[1 - k] })
  )
  const cfdInit = mk(cfdInitShader, "cfdInit", { cfd: cfdGrid, dst: near[0] })

  /* ------------------------------------------------------------ render */

  const EX = GX * EMIT_UP
  const EY = GY * EMIT_UP
  // emission of the planar slice, then what the eye sees through the round jet (depth.wgsl)
  const emission = texture(gpu, { kind: "2d", size: [EX, EY], format: "rgba16float", usage: ["storage_binding", "texture_binding"] })
  const radiance = texture(gpu, { kind: "2d", size: [EX, EY], format: "rgba16float", usage: ["storage_binding", "texture_binding"] })
  const centre = storage(gpu, EX * 8)
  const emitValues = () => {
    const look = { ...PRESETS[preset], ...lookOverride }
    return {
      size: [EX, EY],
      mode: proto === "A" ? 1 : 0,
      tAmbK: 300,
      gasE: look.gasE,
      sootE: look.sootE,
      baseSoot: look.baseSoot,
      bandK: look.bandK,
      band: look.band,
      diamondK: look.diamondK,
      cellL: CELL_L,
      firstX: 0.6 * CELL_L,
      jetU: JET_U,
      seam: SEAM,
      kPerT: A_K_PER_T,
      shockPow: look.shockPow,
    }
  }
  const emit = mk(emitShader, "emit", { gas: gasGrid, emit: emitValues(), cfd: cfdGrid, sa: sa[0], sb: sb[0], near: near[0], lut, emission })
  const emitGroups: [number, number] = [Math.ceil(EX / 16), Math.ceil(EY / 8)]
  const emitSpan: [number, number] = [GX * GH, GY * GH]
  const depthAxis = mk(depthAxisShader, "depthAxis", { axis: { size: [EX, EY], span: emitSpan, ease: 0.25 }, emission, centre })
  const depthValues = (time: number) => ({ size: [EX, EY], span: emitSpan, core: 1.25, rim: 0.4, time, flicker: lookOverride.flicker ?? 0.35, flowU: 4, peak: lookOverride.peak ?? 8 })
  const depthK = mk(depthShader, "depth", { depth: depthValues(0), emission, centre, radiance })

  const hdr = { format: "rgba16float" as GPUTextureFormat }
  const sceneT = target(gpu, { size: view.size, ...hdr })
  const LEVELS = 5
  const levelSize = (i: number) => [Math.max(2, view.size[0] >> (i + 1)), Math.max(2, view.size[1] >> (i + 1))] as const
  const downT: Target[] = Array.from({ length: LEVELS }, (_, i) => target(gpu, { size: levelSize(i), ...hdr }))
  const upT: Target[] = Array.from({ length: LEVELS - 1 }, (_, i) => target(gpu, { size: levelSize(i), ...hdr }))

  const sceneFx = effect(gpu, sceneShader, { label: "flame.scene", set: { radiance, linearSampler: linear } })
  const downFx = effect(gpu, bloomDownShader, { label: "flame.bloomDown", set: { linearSampler: linear } })
  const upFx = effect(gpu, bloomUpShader, { label: "flame.bloomUp", set: { linearSampler: linear } })
  const finalFx = effect(gpu, finalShader, { label: "flame.final", set: { scene: sceneT, bloom: upT[0], linearSampler: linear } })

  let simTime = 0
  let fit = { origin: [0, 0] as [number, number], scale: 1 }
  function layout() {
    const [W, H] = view.size
    sceneT.resize(view.size)
    downT.forEach((t, i) => t.resize(levelSize(i)))
    upT.forEach((t, i) => t.resize(levelSize(i)))
    if (opts.anchor) {
      fit = vertical
        ? { origin: [W / 2, opts.anchor.exitX * W], scale: W / opts.anchor.unitsPerWidth }
        : { origin: [opts.anchor.exitX * W, H / 2], scale: W / opts.anchor.unitsPerWidth }
    } else if (vertical) {
      const scale = Math.min(H / VIEW_W, W / VIEW_H)
      fit = { origin: [W / 2, (H - VIEW_W * scale) / 2 - VIEW_X0 * scale], scale }
    } else {
      const scale = Math.min(W / VIEW_W, H / VIEW_H)
      fit = { origin: [(W - VIEW_W * scale) / 2 - VIEW_X0 * scale, H / 2], scale }
    }
    applyLook()
  }
  // the engine: lit by the plume, frosted by its LOX, colours divided by the exposure
  const sceneValues = () => {
    const look = { ...PRESETS[preset], ...lookOverride }
    return {
      origin: fit.origin,
      scale: fit.scale,
      jetR: proto === "A" ? jet.radius : JET_R,
      span: [GX * GH, GY * GH],
      glow: look.glow,
      invExpo: 1 / look.exposure,
      time: simTime,
      frost: lookOverride.frost ?? 1,
      // the desktop card draws its own vapour layer over the engine
      mist: lookOverride.mist ?? (opts.anchor && !vertical ? 0 : 1),
      down: vertical ? 1 : 0,
    }
  }
  function applyLook() {
    const look = { bloom: 0.2, ...PRESETS[preset], ...lookOverride }
    sceneFx.set({ scene: sceneValues() })
    finalFx.set({ fin: { res: view.size, exposure: look.exposure, bloom: look.bloom, bg: opts.transparent ? [0, 0, 0] : [0.004, 0.005, 0.008], gamma: look.gamma, power: look.power, sat: look.sat, alpha: opts.transparent ? 1 : 0 } })
    emit.set({ emit: emitValues() })
  }

  /* ------------------------------------------------------------- state */

  const zeros = new Float32Array(cells * 4)
  function reset() {
    for (const b of [...vel, ...sa, ...sb]) b.write(zeros)
    pres.write(zeros.subarray(0, cells))
    cfdInit.dispatch(cfdGroups[0], cfdGroups[1])
    const s = srcValues()
    const bnd = boundValues()
    for (const c of source) c.set({ src: s })
    for (const c of divK) c.set({ bound: bnd })
  }

  /** A new exit state takes effect live: the plume reshapes itself, no restart. */
  function applyJet() {
    jd = jetDerived(jet)
    cfdGrid.set(cfdValues())
    const s = srcValues()
    const bnd = boundValues()
    for (const c of source) c.set({ src: s })
    for (const c of divK) c.set({ bound: bnd })
    applyLook()
  }

  let cfdSteps = 0
  let gasSteps = 0
  function stepAll(dtWall: number) {
    // A: whole steps of the compressible solver covering this frame, an even
    // number so the newest state is always in near[0]
    cfdSteps = proto === "A" ? Math.min(96, 2 * Math.max(1, Math.round((jd.aSpeed * dtWall) / jd.dt / 2))) : 0
    gasSteps = GAS_SUBSTEPS
    gasGrid.set({ dt: dtWall / GAS_SUBSTEPS })
    simTime += dtWall
    depthK.set({ depth: depthValues(simTime) })
    sceneFx.set({ scene: sceneValues() })
    track(
      frame(gpu, (f) =>
        f.computePass({ label: "flame.solve" }, (pass) => {
          for (let s = 0; s < cfdSteps; s++) {
            const k = s & 1
            pass.dispatch(cfdStage1[k]!, cfdGroups[0], cfdGroups[1])
            pass.dispatch(cfdStage2[k]!, cfdGroups[0], cfdGroups[1])
          }
          for (let s = 0; s < GAS_SUBSTEPS; s++) {
            const k = s & 1
            pass.dispatch(advect[k]!, gasGroups[0], gasGroups[1])
            pass.dispatch(correct[k]!, gasGroups[0], gasGroups[1])
            pass.dispatch(source[k]!, gasGroups[0], gasGroups[1])
            pass.dispatch(curlK[k]!, gasGroups[0], gasGroups[1])
            pass.dispatch(confine[k]!, gasGroups[0], gasGroups[1])
            pass.dispatch(divK[k]!, gasGroups[0], gasGroups[1])
            for (let j = 0, n = sorSweeps(); j < n; j++) {
              pass.dispatch(sor[0]!, sorGroups[0], sorGroups[1])
              pass.dispatch(sor[1]!, sorGroups[0], sorGroups[1])
            }
            pass.dispatch(project[k]!, gasGroups[0], gasGroups[1])
          }
          pass.dispatch(emit, emitGroups[0], emitGroups[1])
          pass.dispatch(depthAxis, Math.ceil(EX / 64), 1)
          pass.dispatch(depthK, emitGroups[0], emitGroups[1])
        })
      )
    )
  }

  function draw(out: Target = view) {
    track(
      frame(gpu, (f) => {
        f.pass(sceneT, sceneFx)
        let src: Target = sceneT
        downT.forEach((t, i) => {
          downFx.set({ down: { texel: [1 / src.size[0], 1 / src.size[1]], out: t.size, karis: i === 0 ? 1 : 0 }, src })
          f.pass(t, downFx)
          src = t
        })
        for (let i = LEVELS - 2; i >= 0; i--) {
          const coarse = i === LEVELS - 2 ? downT[LEVELS - 1]! : upT[i + 1]!
          upFx.set({ up: { texel: [1 / coarse.size[0], 1 / coarse.size[1]], out: upT[i]!.size }, coarse, fine: downT[i]! })
          f.pass(upT[i]!, upFx)
        }
        f.pass(out, finalFx)
      })
    )
  }

  let inFlight = 0
  function track(f: { done: Promise<void> }) {
    inFlight++
    const settle = () => void inFlight--
    f.done.then(settle, settle)
  }

  /* ----------------------------------------------------------- pointer */

  let pointerAt: { x: number; y: number } | null = null
  let probePos: [number, number] | null = null
  let probeVel: [number, number] = [0, 0]
  let manualProbe = false
  function toDomain(at: { x: number; y: number }): [number, number] {
    const k = view.size[0] / Math.max(1, canvas.clientWidth)
    const dx = at.x * k - fit.origin[0]
    const dy = at.y * k - fit.origin[1]
    // vertical: downstream is down the canvas, +y to the right (as scene.wgsl)
    return vertical ? [dy / fit.scale, dx / fit.scale] : [dx / fit.scale, -dy / fit.scale]
  }
  function updateProbe(dt: number) {
    if (!manualProbe) {
      const next = pointerAt ? toDomain(pointerAt) : null
      const inside = next && next[0] > 0 && next[0] < GX * GH && Math.abs(next[1]) < (GY * GH) / 2
      if (inside && probePos) {
        const v: [number, number] = [(next[0] - probePos[0]) / dt, (next[1] - probePos[1]) / dt]
        const s = Math.hypot(v[0], v[1])
        const k = s > PROBE_VMAX ? PROBE_VMAX / s : 1
        // smooth the pointer's jittery velocity a little
        probeVel = [0.6 * probeVel[0] + 0.4 * v[0] * k, 0.6 * probeVel[1] + 0.4 * v[1] * k]
      } else probeVel = [0, 0]
      probePos = inside ? next : null
    }
    const strength = probePos ? 1 : 0
    probeGas.set({ pos: probePos ?? [0, 0], vel: probeVel, strength })
    probeCfd.set({ pos: probePos ?? [0, 0], vel: [probeVel[0] / jd.aSpeed, probeVel[1] / jd.aSpeed], strength })
  }

  /* -------------------------------------------------------------- loop */

  await Promise.all([
    ...[advect, correct, source, curlK, confine, divK, sor, project, cfdStage1, cfdStage2].flat().map((c) => c.compile()),
    cfdInit.compile(),
    emit.compile(),
    depthAxis.compile(),
    depthK.compile(),
  ])
  const offResize = view.onResize(layout)
  layout()
  reset()

  let raf = 0
  let active = true
  let last = performance.now()
  const frameTimes: number[] = []
  const encodeTimes: number[] = []
  function loop(now: number) {
    if (disposed) return
    raf = requestAnimationFrame(loop)
    const dt = Math.min(Math.max((now - last) / 1000, 1 / 240), 1 / 30)
    last = now
    frameTimes.push(now)
    while (frameTimes.length && frameTimes[0]! < now - 1000) frameTimes.shift()
    if (!active) return
    // don't queue work faster than the GPU finishes it
    if (inFlight >= 4) return
    const t0 = performance.now()
    updateProbe(dt)
    stepAll(dt)
    draw()
    encodeTimes.push(performance.now() - t0)
    if (encodeTimes.length > 60) encodeTimes.shift()
  }
  raf = requestAnimationFrame(loop)

  return {
    setProto(p) {
      if (p === proto) return
      proto = p
      reset()
      applyLook()
    },
    setPreset(p) {
      preset = p
      applyLook()
    },
    setJet(p) {
      jet = clampJet({ ...jet, ...p })
      applyJet()
      return jd.info
    },
    jet: () => ({ params: { ...jet }, info: jd.info }),
    pointer(at) {
      pointerAt = at
    },
    setActive(on) {
      active = on
    },
    preset: () => preset,
    stats() {
      const sorted = [...encodeTimes].sort((a, b) => a - b)
      const fps = frameTimes.length
      const gasCells = GAS_SUBSTEPS * cells * (8 + sorSweeps())
      const cfdCells = cfdSteps * 2 * AX * AY
      return {
        fps,
        encodeMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
        cfdSteps,
        gasSteps,
        mcells: ((gasCells + cfdCells) * fps) / 1e6,
      }
    },
    debug: {
      run(frames) {
        for (let i = 0; i < frames; i++) {
          updateProbe(1 / 60)
          stepAll(1 / 60)
        }
      },
      look(o) {
        lookOverride = o
        applyLook()
      },
      async snapshot() {
        const shot = target(gpu, { size: view.size, format: view.format })
        draw(shot)
        const pixels = new Uint8Array(await shot.color.read({ mipLevel: 0, region: "all" }))
        return { pixels, size: view.size, format: view.format }
      },
      near: async () => new Float32Array(await near[0].read()),
      gas: async () => ({ vel: new Float32Array(await vel[0].read()), sa: new Float32Array(await sa[0].read()) }),
      probe(pos, v = [0, 0]) {
        manualProbe = pos !== null
        probePos = pos
        probeVel = v
      },
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancelAnimationFrame(raf)
      offQuality()
      offResize()
      gpu.dispose()
    },
  }
}

export type { StorageBuffer }
