import { DOWN, ENGINE, FINAL, FLAME, NOISE, SHUTTER, UP, VERT } from "./shaders"
import { calmMotion, plumeFlicker, plumeShake } from "./flicker"
import { createGovernor } from "./governor"
import { qualityState, subscribeQuality } from "../quality/store"

/**
 * The rocket card's plume, in plain WebGL2 so it looks and runs the same in
 * every current browser.
 *
 * The flow was solved offline (`scripts/bake-plume.mjs`): a round supersonic
 * jet with its shock diamonds, shipped as a 512 x 96 texture of pressure,
 * temperature and exhaust fraction. Nothing is simulated on the visitor's GPU;
 * each frame only looks at that jet through turbulence, so a frame's cost is
 * small and always the same.
 *
 *   once        noise (a 64^3 tiling texture), the engine (sphere traced)
 *   each frame  flame (ray march, below canvas resolution) -> shutter blend
 *               -> bloom chain -> final (engine, vapour, tone mapping)
 */

export type Propellant = "methalox" | "kerolox"

export type PlumeOptions = {
  /** The exit plane's distance from the left (portrait: the top) edge, in canvas widths. */
  exitX: number
  /** The nozzle's exit diameter, in canvas widths. */
  exitD: number
  /** Portrait: the engine at the top, firing down. */
  vertical?: boolean
  /** The page colour behind the plume, sRGB 0..1. */
  background: [number, number, number]
  propellant?: Propellant
  onLost?: () => void
}

export type Plume = {
  setActive(on: boolean): void
  /** The pointer in canvas CSS px, or null when it leaves: an obstacle in the flow. */
  pointer(p: { x: number; y: number } | null): void
  setPropellant(p: Propellant): void
  propellant(): Propellant
  stats(): { scale: number; steps: number; size: [number, number]; frames: number; ready: boolean }
  /** Draws one frame at a given time, for headless checks. */
  renderAt(seconds: number, frames?: number): void
  /** One 60 Hz frame on from the last, for headless clips. */
  stepAt(seconds: number): void
  dispose(): void
}

/** Per propellant: thermal glow, burning-layer bands, exhaust bands, (afterburn K, soot opacity, density power), light on the hardware, exposure, streak contrast. */
type Look = { soot: number[]; band: number[]; core: number[]; fuel: number[]; light: number[]; throat: number[]; exposure: number[]; streak: number[] }
const LOOKS: Record<Propellant, Look> = {
  // little soot: a see-through violet-blue sheath, diamonds glowing peach to white
  methalox: {
    soot: [4.2, 1.25, 0.26],
    band: [0.25, 0.13, 0.36],
    core: [0.05, 0.04, 0.13],
    fuel: [480, 0.05, 1.3, 1.45],
    light: [2.2, 1.0, 0.55],
    throat: [2.6, 1.12, 0.5],
    exposure: [0.86],
    streak: [5.0],
  },
  // incandescent soot: opaque, yellow-white, orange where it thins and cools
  kerolox: {
    soot: [11, 3.4, 0.5],
    band: [0.3, 0.1, 0.02],
    core: [0.12, 0.06, 0.02],
    fuel: [650, 0.9, 0.9, 1.1],
    light: [3.2, 1.3, 0.36],
    throat: [4.6, 1.9, 0.45],
    exposure: [0.62],
    streak: [4.2],
  },
}
const LOOK_KEYS = Object.keys(LOOKS.methalox) as (keyof Look)[]

const FIELD_W = 512
const FIELD_H = 96
const NOISE_N = 64
const BLOOM_LEVELS = 6
/** Camera distance from the jet, in exit diameters. */
const CAM = 20
/**
 * The four noise layers, large eddies to streaks: how fast each convects (exit
 * diameters a second) and its texture units per diameter along the jet. The gas
 * itself does 3 km/s, far past what a display can show, so each layer goes as
 * fast as it can without its features jumping more than half their own length
 * between frames at 60 Hz (past that they would seem to stand still or run
 * backwards); the streaks are the longest, so they carry the speed.
 */
const SPEED = [11, 18, 22, 52]
const STRETCH = [0.1, 0.24, 0.5, 0.045]

let fieldData: Promise<Uint16Array> | null = null
/** The baked jet, fetched once per page. The layout is the bake script's: gzipped, byte planes, row deltas. */
function loadField(): Promise<Uint16Array> {
  fieldData ??= fetch("/sims/plume.bin")
    .then((r) => {
      if (!r.ok || !r.body) throw new Error(`plume field: HTTP ${r.status}`)
      return new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
    })
    .then((buf) => {
      const b = new Uint8Array(buf)
      const n = FIELD_W * FIELD_H
      if (b.length !== n * 6) throw new Error("plume field: unexpected size")
      const out = new Uint16Array(n * 4)
      for (let c = 0; c < 3; c++)
        for (let j = 0; j < FIELD_H; j++) {
          let v = 0
          for (let i = 0; i < FIELD_W; i++) {
            const k = c * n + j * FIELD_W + i
            v = (v + (b[k] | (b[n * 3 + k] << 8))) & 0xffff
            out[(j * FIELD_W + i) * 4 + c] = v
          }
        }
      return out
    })
    .catch((e) => {
      fieldData = null
      throw e
    })
  return fieldData
}

type Tex = { tex: WebGLTexture; w: number; h: number; fb: WebGLFramebuffer }
type Prog = { p: WebGLProgram; u: (name: string) => WebGLUniformLocation | null }

export async function startPlume(canvas: HTMLCanvasElement, opts: PlumeOptions): Promise<Plume> {
  const ctx = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "high-performance" })
  if (!ctx) throw new Error("WebGL2 unavailable")
  const gl: WebGL2RenderingContext = ctx
  // HDR render targets: universal on WebGL2 hardware, through one name or the other
  if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) throw new Error("no float render targets")

  let disposed = false
  const dead = () => disposed || gl.isContextLost()
  const onLost = (e: Event) => {
    e.preventDefault()
    cancelAnimationFrame(raf)
    if (!disposed) opts.onLost?.()
  }
  canvas.addEventListener("webglcontextlost", onLost)
  let raf = 0

  /* --------------------------------------------------------- programs */

  const parallel = gl.getExtension("KHR_parallel_shader_compile")
  const vert = gl.createShader(gl.VERTEX_SHADER)!
  gl.shaderSource(vert, VERT)
  gl.compileShader(vert)
  const programs = [NOISE, ENGINE, FLAME.replace("@STRETCH@", STRETCH.map((v) => v.toFixed(4)).join(", ")), SHUTTER, DOWN, UP, FINAL].map((src) => {
    const f = gl.createShader(gl.FRAGMENT_SHADER)!
    gl.shaderSource(f, src)
    gl.compileShader(f)
    const p = gl.createProgram()!
    gl.attachShader(p, vert)
    gl.attachShader(p, f)
    gl.linkProgram(p)
    return { p, f }
  })
  const fieldP = loadField()
  fieldP.catch(() => {}) // awaited below; don't report it twice
  // let the driver compile on its own threads: asking for the result early would block the page
  if (parallel)
    while (!dead() && !programs.every(({ p }) => gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR))) await new Promise((r) => setTimeout(r, 16))
  const field = await fieldP
  const release = () => {
    canvas.removeEventListener("webglcontextlost", onLost)
    gl.getExtension("WEBGL_lose_context")?.loseContext()
  }
  if (dead()) throw new Error("context lost while starting")
  const [pNoise, pEngine, pFlame, pShutter, pDown, pUp, pFinal] = programs.map(({ p, f }): Prog => {
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getShaderInfoLog(f) || gl.getProgramInfoLog(p)
      release()
      throw new Error(`plume shader: ${log}`)
    }
    gl.deleteShader(f)
    const seen = new Map<string, WebGLUniformLocation | null>()
    return {
      p,
      u: (name) => {
        if (!seen.has(name)) seen.set(name, gl.getUniformLocation(p, name))
        return seen.get(name)!
      },
    }
  })
  gl.bindVertexArray(gl.createVertexArray())
  gl.disable(gl.DITHER)

  /* --------------------------------------------------------- textures */

  const clampTex = (target: number, filter: number) => {
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }
  const target = (w: number, h: number): Tex => {
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h)
    clampTex(gl.TEXTURE_2D, gl.LINEAR)
    const fb = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    return { tex, w, h, fb }
  }
  const drop = (t: Tex | null | undefined) => {
    if (!t) return
    gl.deleteTexture(t.tex)
    gl.deleteFramebuffer(t.fb)
  }

  const fieldTex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, fieldTex)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, FIELD_W, FIELD_H)
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, FIELD_W, FIELD_H, gl.RGBA, gl.HALF_FLOAT, field)
  clampTex(gl.TEXTURE_2D, gl.LINEAR)

  const noiseTex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_3D, noiseTex)
  gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, NOISE_N, NOISE_N, NOISE_N)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)

  const bind = (unit: number, tex: WebGLTexture, target: number = gl.TEXTURE_2D) => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(target, tex)
  }
  const use = (prog: Prog, fb: WebGLFramebuffer | null, w: number, h: number, view: number[] = [1, 1, 0, 0]) => {
    gl.useProgram(prog.p)
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.viewport(0, 0, w, h)
    gl.uniform4fv(prog.u("uView"), view)
    gl.uniform1f(prog.u("uDown"), opts.vertical ? 1 : 0)
  }
  const tri = () => gl.drawArrays(gl.TRIANGLES, 0, 3)

  {
    const fb = gl.createFramebuffer()!
    use(pNoise, fb, NOISE_N, NOISE_N)
    for (let i = 0; i < NOISE_N; i++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, noiseTex, 0, i)
      gl.uniform1f(pNoise.u("uSlice"), (i + 0.5) / NOISE_N)
      tri()
    }
    gl.deleteFramebuffer(fb)
  }

  /* ----------------------------------------------------------- layout */

  let W = 0, H = 0 // canvas pixels
  let cssW = 0, cssH = 0
  let view = [1, 1, 0, 0] // uv -> world, screen axes
  let camX = 0
  let flame: Tex[] = []
  let bloom: Tex[] = []
  type Engine = { base: Tex; plume: Tex; fb: WebGLFramebuffer; rect: number[]; view: number[]; strip: number }
  let engine: Engine | null = null // on screen
  let drawing: Engine | null = null // being drawn for a new layout, swapped in once whole
  let history = 0 // which of flame[1..2] holds the last blended frame
  let fresh = true

  const steps = () => (qualityState().effective === "low" || opts.vertical ? 18 : 24)
  const governor = createGovernor()

  function dropFlame() {
    flame.forEach(drop)
    bloom.forEach(drop)
    flame = []
    bloom = []
  }
  /** Flame and bloom targets, at the governor's share of the canvas's CSS size. */
  function layoutFlame() {
    dropFlame()
    const s = governor.scale() * (qualityState().effective === "low" ? 0.7 : 1)
    // enough texels for the flame's own detail; more would only cost time
    const px = Math.min(1, 1500 / Math.max(cssW, cssH)) * s
    const w = Math.max(64, Math.round(cssW * px)), h = Math.max(48, Math.round(cssH * px))
    flame = [target(w, h), target(w, h), target(w, h)]
    let bw = Math.min(480, cssW / 2), bh = (bw * cssH) / cssW
    for (let i = 0; i < BLOOM_LEVELS && Math.min(bw, bh) >= 3; i++) {
      bloom.push(target(Math.max(2, Math.round(bw)), Math.max(2, Math.round(bh))))
      bw /= 2
      bh /= 2
    }
    fresh = true
  }
  function dropEngine(e: Engine | null) {
    if (!e) return
    drop(e.base)
    drop(e.plume)
    gl.deleteFramebuffer(e.fb)
  }
  function layoutEngine() {
    dropEngine(drawing)
    // the engine's box on screen, in world units along the screen axes, clipped to the canvas
    const box = opts.vertical ? [-1.15, 1.15, -0.12, 4.7] : [-4.7, 0.12, -1.15, 1.15]
    const x0 = Math.max(box[0], view[2]), x1 = Math.min(box[1], view[2] + view[0])
    const y0 = Math.max(box[2], view[3]), y1 = Math.min(box[3], view[3] + view[1])
    const max = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE))
    const w = Math.min(max, Math.max(2, Math.ceil(((x1 - x0) / view[0]) * W) * 2))
    const h = Math.min(max, Math.max(2, Math.ceil(((y1 - y0) / view[1]) * H) * 2))
    const base = target(w, h), plume = target(w, h)
    for (const t of [base, plume]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    const fb = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, base.tex, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, plume.tex, 0)
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
    drawing = {
      base, plume, fb, strip: 0,
      rect: [(x0 - view[2]) / view[0], (y0 - view[3]) / view[1], view[0] / (x1 - x0), view[1] / (y1 - y0)],
      view: [x1 - x0, y1 - y0, x0, y0],
    }
  }
  /** The engine in strips, one a frame, so drawing it never holds a frame up. */
  const STRIPS = 16
  function drawEngine(n: number) {
    if (!drawing) return
    const { base, fb } = drawing
    use(pEngine, fb, base.w, base.h, drawing.view)
    bind(0, noiseTex, gl.TEXTURE_3D)
    gl.uniform1i(pEngine.u("uNoise"), 0)
    gl.uniform3f(pEngine.u("uCam"), camX, CAM, 0)
    gl.enable(gl.SCISSOR_TEST)
    for (; n > 0 && drawing.strip < STRIPS; n--, drawing.strip++) {
      const a = Math.floor((drawing.strip * base.w) / STRIPS), b = Math.floor(((drawing.strip + 1) * base.w) / STRIPS)
      gl.scissor(a, 0, b - a, base.h)
      tri()
    }
    gl.disable(gl.SCISSOR_TEST)
    if (drawing.strip >= STRIPS) {
      dropEngine(engine)
      engine = drawing
      drawing = null
    }
  }

  function layout() {
    const r = canvas.getBoundingClientRect()
    const w = canvas.clientWidth || r.width, h = canvas.clientHeight || r.height
    if (w < 2 || h < 2) return false
    // sharp enough for the engine's edges; past ~2.2 megapixels this pass would cost more than the flame
    const cap = qualityState().effective === "low" || governor.struggling() ? 1 : Math.max(1, Math.sqrt(2.2e6 / (w * h)))
    const dpr = Math.min(window.devicePixelRatio || 1, 2, cap)
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr)
    if (pw === W && ph === H && flame.length) return true
    W = canvas.width = pw
    H = canvas.height = ph
    cssW = w
    cssH = h
    const D = opts.exitD * w // px per world unit
    if (opts.vertical) {
      view = [w / D, h / D, -0.5 * (w / D), -(h - opts.exitX * w) / D]
      camX = Math.min(4, (h * 0.4) / D - (opts.exitX * w) / D + 2)
    } else {
      view = [w / D, h / D, -opts.exitX * (w / D), -0.5 * (h / D)]
      camX = (0.5 - opts.exitX) * (w / D)
    }
    layoutFlame()
    layoutEngine()
    governor.reset()
    return true
  }

  /* ------------------------------------------------------------ frame */

  let which: Propellant = opts.propellant ?? "methalox"
  const look = structuredClone(LOOKS[which])
  const phase = [0, 0, 0, 0]
  const calm = calmMotion()
  let frame = 0
  let fade = 0
  const probe = { x: 0, y: 0, tx: 0, ty: 0, s: 0, on: false }

  function draw(t: number, dt: number) {
    const ease = 1 - Math.exp(-dt * 5)
    for (const k of LOOK_KEYS) for (let i = 0; i < look[k].length; i++) look[k][i] += (LOOKS[which][k][i] - look[k][i]) * ease
    const follow = 1 - Math.exp(-dt * 14)
    probe.x += (probe.tx - probe.x) * follow
    probe.y += (probe.ty - probe.y) * follow
    probe.s += ((probe.on ? 1 : 0) - probe.s) * (1 - Math.exp(-dt * 6))
    fade = Math.min(1, fade + dt / 0.5)
    for (let i = 0; i < 4; i++) phase[i] = (phase[i] + dt * SPEED[i] * STRETCH[i] * (calm ? 0.25 : 1)) % 1
    frame = (frame + 1) % 64
    const flick = calm ? 1 : plumeFlicker(t)
    const shake = calm ? [0, 0] : plumeShake(t)

    const [cur, ...hist] = flame
    use(pFlame, cur.fb, cur.w, cur.h, view)
    bind(0, fieldTex)
    bind(1, noiseTex, gl.TEXTURE_3D)
    gl.uniform1i(pFlame.u("uField"), 0)
    gl.uniform1i(pFlame.u("uNoise"), 1)
    gl.uniform3f(pFlame.u("uCam"), camX, CAM, 0)
    gl.uniform4f(pFlame.u("uPhase"), phase[0], phase[1], phase[2], phase[3])
    gl.uniform4f(pFlame.u("uProbe"), probe.x, probe.y, probe.s, 0)
    gl.uniform1f(pFlame.u("uStreak"), look.streak[0])
    gl.uniform1f(pFlame.u("uJolt"), calm ? 0 : 0.012 * Math.sin(t * 61) + 0.01 * Math.sin(t * 97.3 + 1))
    gl.uniform1f(pFlame.u("uSteps"), steps())
    gl.uniform1f(pFlame.u("uFrame"), frame)
    gl.uniform3fv(pFlame.u("uSoot"), look.soot)
    gl.uniform3fv(pFlame.u("uBand"), look.band)
    gl.uniform3fv(pFlame.u("uCore"), look.core)
    gl.uniform4fv(pFlame.u("uFuel"), look.fuel)
    tri()

    // a 1/45 s shutter, whatever the display's refresh rate
    const out = hist[1 - history]
    use(pShutter, out.fb, out.w, out.h)
    bind(0, cur.tex)
    bind(1, hist[history].tex)
    gl.uniform1i(pShutter.u("uNew"), 0)
    gl.uniform1i(pShutter.u("uOld"), 1)
    gl.uniform1f(pShutter.u("uMix"), fresh ? 1 : 1 - Math.exp(-dt / 0.022))
    tri()
    history = 1 - history
    fresh = false

    let src = out
    for (const b of bloom) {
      use(pDown, b.fb, b.w, b.h)
      bind(0, src.tex)
      gl.uniform1i(pDown.u("uSrc"), 0)
      gl.uniform2f(pDown.u("uTexel"), 0.5 / b.w, 0.5 / b.h)
      tri()
      src = b
    }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    for (let i = bloom.length - 1; i > 0; i--) {
      const s = bloom[i], d = bloom[i - 1]
      use(pUp, d.fb, d.w, d.h)
      bind(0, s.tex)
      gl.uniform1i(pUp.u("uSrc"), 0)
      gl.uniform2f(pUp.u("uTexel"), 1 / s.w, 1 / s.h)
      gl.uniform1f(pUp.u("uGain"), 0.85)
      tri()
    }
    gl.disable(gl.BLEND)

    use(pFinal, null, W, H, view)
    bind(0, out.tex)
    bind(1, bloom[0].tex)
    bind(2, engine!.base.tex)
    bind(3, engine!.plume.tex)
    bind(4, noiseTex, gl.TEXTURE_3D)
    gl.uniform1i(pFinal.u("uFlame"), 0)
    gl.uniform1i(pFinal.u("uBloom"), 1)
    gl.uniform1i(pFinal.u("uBase"), 2)
    gl.uniform1i(pFinal.u("uPlume"), 3)
    gl.uniform1i(pFinal.u("uNoise"), 4)
    gl.uniform4fv(pFinal.u("uRect"), engine!.rect)
    gl.uniform2f(pFinal.u("uFlameSize"), out.w, out.h)
    gl.uniform3fv(pFinal.u("uBg"), opts.background)
    gl.uniform3fv(pFinal.u("uLight"), look.light.map((v) => v * flick * 0.9))
    gl.uniform3fv(pFinal.u("uThroat"), look.throat.map((v) => v * flick))
    gl.uniform1f(pFinal.u("uBloomAmt"), 0.085)
    gl.uniform1f(pFinal.u("uExposure"), look.exposure[0] * flick)
    // shake is in px at 1440: scale it with the engine
    const px = (opts.exitD * cssW) / 92
    gl.uniform2f(pFinal.u("uShake"), (-shake[0] * px) / cssW, (-shake[1] * px) / cssH)
    gl.uniform1f(pFinal.u("uTime"), t % 2000)
    gl.uniform1f(pFinal.u("uFade"), fade * fade * (3 - 2 * fade))
    tri()
  }

  /* ------------------------------------------------------------- loop */

  let active = false
  let last = 0
  let dtAvg = 1 / 60
  let count = 0
  let dirty = true

  function tick(now: number) {
    raf = 0
    if (dead()) return
    const raw = last ? (now - last) / 1000 : 1 / 60
    last = now
    if (dirty) {
      if (!layout()) {
        // not laid out yet; the resize observer calls again
        last = 0
        return
      }
      dirty = false
    }
    // already on screen with nothing drawn yet: don't show the flame without its engine
    if (drawing) drawEngine(engine ? 1 : active ? 4 : 1)
    if (!active) {
      // off screen: finish the engine and draw one frame, so arriving costs nothing
      if (drawing) schedule()
      else if (count === 0) {
        draw(now / 1000, 1 / 60)
        fade = 0
        count++
      }
      return
    }
    // The flow moves by the display's steady frame interval, not each frame's
    // measured one: rAF timestamps jitter, and following them shows as judder.
    const dt = Math.min(raw, 0.05)
    dtAvg += (dt - dtAvg) * (Math.abs(dt - dtAvg) > 0.4 * dtAvg ? 0.5 : 0.08)
    if (!engine) return schedule()
    if (governor.frame(raw * 1000)) {
      const rough = governor.struggling() && W > cssW * 1.05
      layoutFlame()
      if (rough) dirty = true // the canvas itself drops to 1x next frame
    }
    draw(now / 1000, dtAvg)
    count++
    schedule()
  }
  function schedule() {
    if (!raf && !disposed) raf = requestAnimationFrame(tick)
  }

  const observer = new ResizeObserver(() => {
    dirty = true
    schedule()
  })
  observer.observe(canvas)
  const offQuality = subscribeQuality(() => {
    dirty = true
    dropFlame() // forces the layout to rebuild at the new tier
    schedule()
  })
  schedule()

  return {
    setActive(on) {
      if (on === active) return
      active = on
      last = 0
      governor.reset()
      schedule()
    },
    pointer(p) {
      probe.on = !!p
      if (!p || !cssW) return
      const u = p.x / cssW, v = 1 - p.y / cssH
      const sx = u * view[0] + view[2], sy = v * view[1] + view[3]
      const x = opts.vertical ? -sy : sx, y = opts.vertical ? sx : sy
      probe.on = x > 0.15
      probe.tx = x
      probe.ty = y
      // arrive in place rather than sweeping in from wherever it last was
      if (probe.s < 0.02) {
        probe.x = x
        probe.y = y
      }
    },
    setPropellant(p) {
      which = p
    },
    propellant: () => which,
    stats: () => ({ scale: governor.scale(), steps: steps(), size: flame[0] ? [flame[0].w, flame[0].h] : [0, 0], frames: count, ready: !!engine && !drawing }),
    renderAt(seconds, frames = 4) {
      if (!layout()) return
      dirty = false
      drawEngine(STRIPS)
      fade = 1
      SPEED.forEach((v, i) => (phase[i] = (seconds * v * STRETCH[i]) % 1))
      for (let i = 0; i < frames; i++) draw(seconds + i / 60, 1 / 60)
    },
    stepAt: (seconds) => draw(seconds, 1 / 60),
    dispose() {
      if (disposed) return
      disposed = true
      cancelAnimationFrame(raf)
      observer.disconnect()
      offQuality()
      release()
    },
  }
}
