"use client"

import { useEffect, useMemo, useRef } from "react"
import { Canvas, useFrame, useThree, type ThreeElements } from "@react-three/fiber"
import * as THREE from "three"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"
import { PlumeCard } from "./plume/plume-card"
import { calmMotion, plumeFlicker, plumeLevel, plumeShake } from "./plume/flicker"
import { useOnScreenActive } from "@/components/space/on-screen"
import { useIsMobile } from "@/components/space/use-mobile"
import { Prewarm, fastShaders } from "./prewarm"

/** The panel behind everything: --surface-sunken. */
const PANEL_BG = "03050a"

/**
 * UNSW Rocketry: a static-fire test range.
 *
 * Two layers:
 *   1. the engine and its plume (`plume/`), firing sideways across the top of
 *      the panel, kept above the heading;
 *   2. a transparent orthographic three.js layer over the whole panel, in
 *      panel pixels: the pad with range markings, lit by the plume, and a
 *      guided rocket lying on cradles in the foreground.
 */

// Where the plume's canvas sits in the panel, as fractions: full width, short
// enough that the plume clears the heading below it.
type Box = { left: number; top: number; width: number; height: number }
const SIM_BOX: Box = { left: 0, top: 0, width: 1, height: 0.66 }

/**
 * Engine placement in panel pixels: `s` px per scene unit (the panel is three
 * units wide), origin on the left edge at the jet's axis.
 */
function simLayout(W: number, H: number, box: Box) {
  const cw = W * box.width
  const ch = H * box.height
  const s = cw / 3
  return { ox: W * box.left, oy: H * box.top + ch / 2, s }
}

// The engine in scene units: outer radius of the chamber wall, and where the
// exit plane is.
const R_CHAMBER = 0.113
const X_EXIT = 0.5
const EXIT_D = 0.192 // the exit plane's diameter
const TILT = 0.55 // floor tilt toward the camera, radians

/* --------------------------------------------------------------- materials */

const M = {
  steel: new THREE.MeshStandardMaterial({ color: "#3b4048", metalness: 0.85, roughness: 0.35 }),
  steelDark: new THREE.MeshStandardMaterial({ color: "#22262c", metalness: 0.8, roughness: 0.45 }),
  hazard: new THREE.MeshStandardMaterial({ color: "#e2b21c", metalness: 0.1, roughness: 0.6 }),
  pipe: new THREE.MeshStandardMaterial({ color: "#a7adb6", metalness: 1, roughness: 0.25 }),
  cell: new THREE.MeshStandardMaterial({ color: "#c63b2b", metalness: 0.4, roughness: 0.4 }),
  body: new THREE.MeshStandardMaterial({ color: "#e6e8ec", metalness: 0.15, roughness: 0.38 }),
  black: new THREE.MeshStandardMaterial({ color: "#16181c", metalness: 0.5, roughness: 0.4 }),
  blue: new THREE.MeshStandardMaterial({ color: "#2f6fd6", metalness: 0.2, roughness: 0.4 }),
  orange: new THREE.MeshStandardMaterial({ color: "#ff7a1a", metalness: 0.2, roughness: 0.4 }),
  fin: new THREE.MeshStandardMaterial({ color: "#c9ccd2", metalness: 0.7, roughness: 0.3 }),
  glass: new THREE.MeshPhysicalMaterial({
    color: "#cfe6ff", metalness: 0, roughness: 0.04, transparent: true, opacity: 0.28, clearcoat: 1, depthWrite: false,
  }),
  seeker: new THREE.MeshStandardMaterial({ color: "#0d0f12", metalness: 0.6, roughness: 0.2 }),
  gold: new THREE.MeshStandardMaterial({ color: "#d4a548", metalness: 1, roughness: 0.25 }),
  pin: new THREE.MeshStandardMaterial({ color: "#d61f1f", metalness: 0.3, roughness: 0.4 }),
  cradle: new THREE.MeshStandardMaterial({ color: "#5a5f68", metalness: 0.6, roughness: 0.5 }),
  bay: new THREE.MeshStandardMaterial({ color: "#0b0c0f", metalness: 0.3, roughness: 0.8, side: THREE.DoubleSide }),
}

const BOX = new THREE.BoxGeometry(1, 1, 1)
const CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 32)

/* ------------------------------------------------------------------ floor */

/** Concrete pad, expansion joints, a keep-out stripe and range markings under the plume. */
function useFloorTexture(W: number, ox: number, s: number, depth: number) {
  return useMemo(() => {
    const cw = 2048
    const chh = 1024
    const c = document.createElement("canvas")
    c.width = cw
    c.height = chh
    const g = c.getContext("2d")!
    const worldW = W * 3
    const X = (localX: number) => ((localX + worldW / 2) / worldW) * cw
    const Z = (z: number) => (z / depth) * chh

    g.fillStyle = "#16181d"
    g.fillRect(0, 0, cw, chh)
    // aggregate speckle
    let seed = 7
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
    for (let i = 0; i < 9000; i++) {
      const l = 20 + rand() * 18
      g.fillStyle = `rgba(${l},${l + 1},${l + 4},0.5)`
      g.fillRect(rand() * cw, rand() * chh, 2, 2)
    }
    // expansion joints every 4 m (1 m = exit diameter = 0.192 sim units)
    const metre = 0.192 * s
    g.strokeStyle = "rgba(0,0,0,0.55)"
    g.lineWidth = 3
    for (let x = -worldW / 2; x < worldW / 2; x += metre * 4) {
      g.beginPath(); g.moveTo(X(x), 0); g.lineTo(X(x), chh); g.stroke()
    }
    for (let z = metre * 4; z < depth; z += metre * 4) {
      g.beginPath(); g.moveTo(0, Z(z)); g.lineTo(cw, Z(z)); g.stroke()
    }
    // keep-out stripe along the stand
    const localOx = ox - W / 2
    const x0 = X(localOx - 0.4 * s)
    const x1 = X(localOx + 0.35 * s)
    g.save()
    g.beginPath(); g.rect(x0, Z(4), x1 - x0, Z(18)); g.clip()
    g.fillStyle = "#e2b21c"; g.fillRect(x0, Z(4), x1 - x0, Z(18))
    g.fillStyle = "#111"
    for (let x = x0 - 60; x < x1; x += 28) {
      g.beginPath(); g.moveTo(x, Z(22)); g.lineTo(x + 14, Z(22)); g.lineTo(x + 30, Z(4)); g.lineTo(x + 16, Z(4)); g.fill()
    }
    g.restore()
    // range markings: 0-10 m downrange of the exit plane, a tick per metre
    g.fillStyle = "rgba(230,232,236,0.7)"
    g.font = "600 17px ui-monospace, monospace"
    g.textAlign = "center"
    const exit = localOx + X_EXIT * s
    for (let m = 0; m <= 10; m++) {
      const x = X(exit + m * metre)
      g.fillRect(x - 1, Z(30), 2, m % 5 === 0 ? Z(26) : Z(14))
      if (m % 5 === 0) g.fillText(`${m} m`, x, Z(30) + Z(46))
    }
    g.fillRect(X(exit), Z(30), X(exit + 10 * metre) - X(exit), 2)

    const map = new THREE.CanvasTexture(c)
    map.colorSpace = THREE.SRGBColorSpace
    map.anisotropy = 8

    // fade the far edge into the sim background and the sides into the page
    const f = document.createElement("canvas")
    f.width = 256
    f.height = 128
    const fg = f.getContext("2d")!
    const v = fg.createLinearGradient(0, 0, 0, 128)
    v.addColorStop(0, "#000")
    v.addColorStop(0.3, "#fff")
    v.addColorStop(1, "#fff")
    fg.fillStyle = v
    fg.fillRect(0, 0, 256, 128)
    fg.globalCompositeOperation = "multiply"
    const h = fg.createLinearGradient(0, 0, 256, 0)
    h.addColorStop(0, "#000")
    h.addColorStop(0.3, "#fff")
    h.addColorStop(0.75, "#fff")
    h.addColorStop(1, "#000")
    fg.fillStyle = h
    fg.fillRect(0, 0, 256, 128)
    return { map, alpha: new THREE.CanvasTexture(f) }
  }, [W, ox, s, depth])
}

/* ---------------------------------------------------------------- missile */

/** Red REMOVE BEFORE FLIGHT streamer texture. */
function useStreamerTexture() {
  return useMemo(() => {
    const c = document.createElement("canvas")
    c.width = 64
    c.height = 512
    const g = c.getContext("2d")!
    g.fillStyle = "#c8161d"
    g.fillRect(0, 0, 64, 512)
    g.save()
    g.translate(32, 256)
    g.rotate(Math.PI / 2)
    g.fillStyle = "#fff"
    g.font = "700 30px ui-sans-serif, system-ui"
    g.textAlign = "center"
    g.textBaseline = "middle"
    g.fillText("REMOVE BEFORE FLIGHT", 0, 0)
    g.restore()
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    return t
  }, [])
}

/**
 * A guided test round lying on two cradles: glass seeker dome over a
 * gimballed seeker, ogive, airbrakes mid-body, four actuated aft fins,
 * launch lugs, and pull pins with streamers. Built along +X (nose), in px.
 */
const BRAKE_LEN = 40
const BRAKE_W = 0.95 // radians of circumference per panel

function GuidedRocket(props: ThreeElements["group"]) {
  const L = 520
  const R = 24
  const nose0 = L / 2 - 110 // ogive start
  const nose1 = L / 2 - 26 // ogive end / dome seat
  const aft = -L / 2 + 40

  const seeker = useRef<THREE.Group>(null)
  const brakes = useRef<THREE.Group[]>([])
  const fins = useRef<THREE.Group[]>([])
  const streamers = useRef<THREE.Mesh[]>([])
  const streamerMap = useStreamerTexture()

  const { ogive, fin, boattail, nozzle, brakePanel, brakeBay } = useMemo(() => {
    // a curved strip of skin centred on +Y, axis along X: cylinder theta is
    // measured from +Z, and rotateZ(-90deg) maps that to -Y, hence the offset
    const arc = (r: number, w: number) => {
      const g = new THREE.CylinderGeometry(r, r, BRAKE_LEN * (w / BRAKE_W), 16, 1, true, -Math.PI / 2 - w / 2, w)
      g.rotateZ(-Math.PI / 2)
      return g
    }
    const brakePanel = arc(R + 0.6, BRAKE_W)
    const brakeBay = arc(R + 0.25, BRAKE_W * 1.06)
    const pts: THREE.Vector2[] = []
    for (let i = 0; i <= 20; i++) {
      const t = i / 20
      pts.push(new THREE.Vector2(R * (1 - 0.28 * Math.pow(t, 1.6)), t * (nose1 - nose0)))
    }
    const ogive = new THREE.LatheGeometry(pts, 40)
    ogive.rotateZ(-Math.PI / 2)
    const shape = new THREE.Shape()
    shape.moveTo(10, 0)
    shape.lineTo(-62, 0)
    shape.lineTo(-56, 46)
    shape.lineTo(-24, 46)
    shape.closePath()
    const fin = new THREE.ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false })
    fin.translate(0, 0, -1.5)
    const boattail = new THREE.CylinderGeometry(R, R * 0.82, 30, 40)
    boattail.rotateZ(Math.PI / 2)
    const nozzle = new THREE.CylinderGeometry(R * 0.5, R * 0.7, 18, 32, 1, true)
    nozzle.rotateZ(Math.PI / 2)
    return { ogive, fin, boattail, nozzle, brakePanel, brakeBay }
  }, [nose0, nose1])
  useEffect(
    () => () => [ogive, fin, boattail, nozzle, brakePanel, brakeBay].forEach((g) => g.dispose()),
    [ogive, fin, boattail, nozzle, brakePanel, brakeBay]
  )

  useFrame((state) => {
    const t = state.clock.getElapsedTime()
    if (seeker.current) {
      seeker.current.rotation.y = Math.sin(t * 0.9) * 0.45
      seeker.current.rotation.z = Math.sin(t * 0.63 + 1) * 0.35
    }
    // airbrakes: small, continuous trim movements around a part-open set point
    const deploy = 0.08 + 0.07 * (0.5 + 0.5 * Math.sin(t * 1.1)) + 0.025 * Math.sin(t * 3.7)
    brakes.current.forEach((b) => b && (b.rotation.z = -deploy))
    // fins: a guidance-loop dither, opposite pairs in roll
    fins.current.forEach((f, i) => f && (f.rotation.y = Math.sin(t * 2.1 + (i % 2) * Math.PI) * 0.28 + Math.sin(t * 5.3 + i) * 0.05))
    streamers.current.forEach((m, i) => {
      if (!m) return
      m.rotation.x = Math.sin(t * 3 + i * 1.7) * 0.03
      m.rotation.z = Math.sin(t * 2.2 + i) * 0.02
    })
  })

  const ring = (x: number, w: number, mat: THREE.Material) => (
    <mesh geometry={CYL} material={mat} position={[x, 0, 0]} rotation={[0, 0, Math.PI / 2]} scale={[R * 2.02, w, R * 2.02]} />
  )
  const streamer = (i: number, position: [number, number, number]) => (
    <group position={position}>
      <mesh geometry={CYL} material={M.pin} scale={[2.2, 14, 2.2]} position={[0, 7, 0]} />
      <mesh
        ref={(m) => { if (m) streamers.current[i] = m }}
        position={[0, 14, 0]}
      >
        <mesh position={[0, -2, 30]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[10, 64]} />
          <meshStandardMaterial map={streamerMap} side={THREE.DoubleSide} roughness={0.7} />
        </mesh>
      </mesh>
    </group>
  )

  const xBrake = 30
  const xFin = aft + 22
  return (
    <group {...props}>
      {/* airframe */}
      <mesh geometry={CYL} material={M.body} position={[(nose0 + aft) / 2, 0, 0]} rotation={[0, 0, Math.PI / 2]} scale={[R * 2, nose0 - aft, R * 2]} />
      <mesh geometry={ogive} material={M.body} position={[nose0, 0, 0]} />
      <mesh geometry={boattail} material={M.body} position={[aft - 15, 0, 0]} />
      <mesh geometry={nozzle} material={M.black} position={[aft - 38, 0, 0]} />
      {ring(nose0 - 16, 10, M.blue)}
      {ring(nose0 - 30, 4, M.black)}
      {ring(xBrake - 34, 8, M.orange)}
      {ring(aft + 70, 4, M.black)}

      {/* seeker: glass dome over a gimballed head */}
      <group position={[nose1, 0, 0]}>
        <mesh material={M.glass}>
          <sphereGeometry args={[R * 0.72, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2]} />
        </mesh>
        <group rotation={[0, 0, -Math.PI / 2]}>
          <mesh material={M.glass} rotation={[0, 0, 0]}>
            <sphereGeometry args={[R * 0.72, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2]} />
          </mesh>
        </group>
        <group ref={seeker}>
          <mesh geometry={CYL} material={M.seeker} rotation={[0, 0, Math.PI / 2]} position={[4, 0, 0]} scale={[R * 0.9, 4, R * 0.9]} />
          <mesh material={M.gold} position={[6.5, 0, 0]} rotation={[0, Math.PI / 2, 0]}>
            <torusGeometry args={[R * 0.36, 1.2, 8, 32]} />
          </mesh>
          <mesh material={M.glass} position={[7, 0, 0]}>
            <sphereGeometry args={[R * 0.22, 16, 12]} />
          </mesh>
        </group>
      </group>

      {/* airbrakes: skin panels flush with the airframe, hinged at the forward
          edge; opening one exposes the dark bay cut into the body beneath it */}
      {[0, 1, 2, 3].map((i) => (
        <group key={`b${i}`} rotation={[i * (Math.PI / 2) + Math.PI / 4, 0, 0]}>
          <mesh geometry={brakeBay} material={M.bay} position={[xBrake, 0, 0]} />
          <group ref={(g) => { if (g) brakes.current[i] = g }} position={[xBrake + BRAKE_LEN / 2, R, 0]}>
            <mesh geometry={brakePanel} material={M.body} position={[-BRAKE_LEN / 2, -R, 0]} />
          </group>
        </group>
      ))}

      {/* aft control fins, each rotating about its own radial axis */}
      {[0, 1, 2, 3].map((i) => (
        <group key={`f${i}`} rotation={[i * (Math.PI / 2) + Math.PI / 4, 0, 0]}>
          <group ref={(g) => { if (g) fins.current[i] = g }} position={[xFin - 24, R, 0]}>
            <mesh geometry={fin} material={M.fin} position={[24, 0, 0]} />
          </group>
        </group>
      ))}

      {/* launch lugs */}
      <mesh geometry={BOX} material={M.black} position={[-90, R + 3, 0]} scale={[16, 6, 8]} />
      <mesh geometry={BOX} material={M.black} position={[110, R + 3, 0]} scale={[16, 6, 8]} />

      {/* safety pins with streamers: airbrake lock, fin lock, seeker cover */}
      <group rotation={[-0.35, 0, 0]}>
        {streamer(0, [xBrake - 10, R, 0])}
        {streamer(1, [xFin - 10, R, 0])}
        {streamer(2, [nose0 + 20, R * 0.9, 0])}
      </group>

      {/* cradles */}
      {[-120, 110].map((x) => (
        <group key={x} position={[x, -R, 0]}>
          <mesh geometry={BOX} material={M.cradle} position={[0, -12, 0]} scale={[26, 10, R * 2.6]} />
          <mesh geometry={BOX} material={M.cradle} position={[0, -2, R * 0.75]} rotation={[0.7, 0, 0]} scale={[22, 6, R * 0.9]} />
          <mesh geometry={BOX} material={M.cradle} position={[0, -2, -R * 0.75]} rotation={[-0.7, 0, 0]} scale={[22, 6, R * 0.9]} />
        </group>
      ))}
    </group>
  )
}

/* ------------------------------------------------------------------- scene */

function Environment() {
  const { gl, scene } = useThree()
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl)
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = env
    scene.environmentIntensity = 0.4
    return () => {
      scene.environment = null
      env.dispose()
      pmrem.dispose()
    }
  }, [gl, scene])
  return null
}

/**
 * The plume's own light on the pad and the rocket, flickering with the burn.
 *
 * The rocket gets a few point lights strung along the jet. The pad is lit in
 * its own shader by the whole length of the jet as a line of light, so the
 * concrete glows in a long pool under the plume, with a soft glossy streak.
 */
function PlumeLights({ ox, oy, s }: { ox: number; oy: number; s: number }) {
  const { size } = useThree()
  const lights = useRef<(THREE.PointLight | null)[]>([])
  useFrame(() => {
    const f = plumeFlicker(performance.now() / 1000) * plumeLevel.value
    lights.current.forEach((l) => l && (l.intensity = 0.95 * f))
  })
  return [0.35, 1.0, 1.7].map((d, i) => (
    <pointLight
      key={d}
      ref={(l) => { lights.current[i] = l }}
      position={[ox + (X_EXIT + d) * s - size.width / 2, size.height / 2 - oy, s * 0.45]}
      color={i ? "#ff9d66" : "#ffb27a"}
      decay={0}
      intensity={0.95}
    />
  ))
}

/** The pad's concrete, lit by the jet as a line of light from the exit plane downstream. */
function usePadMaterial(map: THREE.Texture, alphaMap: THREE.Texture, jet: { x0: number; x1: number; y: number; reach: number }) {
  const { mat, uniforms } = useMemo(() => {
    const uniforms = {
      uJet: { value: new THREE.Vector4() },
      uFlick: { value: 1 },
    }
    const mat = new THREE.MeshStandardMaterial({ color: "#5c6068", transparent: true, depthWrite: false, roughness: 0.95, metalness: 0, envMapIntensity: 0.3 })
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms)
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vPad; varying vec3 vPadN;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPad = (modelMatrix * vec4(position, 1.0)).xyz; vPadN = normalize(mat3(modelMatrix) * normal);")
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vPad; varying vec3 vPadN; uniform vec4 uJet; uniform float uFlick;")
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            // irradiance of a line light (jet from uJet.x to uJet.y at height uJet.z, z = 0), dimming downstream
            vec3 n = normalize(vPadN);
            vec3 e = vec3(0.0);
            float gloss = 0.0;
            for (int i = 0; i < 6; i++) {
              float t = (float(i) + 0.5) / 6.0;
              vec3 l = vec3(mix(uJet.x, uJet.y, t), uJet.z, 0.0) - vPad;
              float d2 = dot(l, l) / (uJet.w * uJet.w);
              vec3 u = normalize(l);
              e += mix(vec3(1.0, 0.56, 0.3), vec3(0.8, 0.36, 0.3), t) * (1.0 - 0.6 * t) * max(dot(n, u), 0.0) / (0.12 + d2);
              vec3 h = normalize(u + vec3(0.0, 0.0, 1.0));
              gloss += pow(max(dot(n, h), 0.0), 26.0) * (1.0 - 0.6 * t);
            }
            totalEmissiveRadiance += uFlick * (diffuseColor.rgb * e * 3.2 + vec3(1.0, 0.58, 0.34) * gloss * 0.035);
          }`
        )
    }
    return { mat, uniforms }
  }, [])
  useEffect(() => () => mat.dispose(), [mat])
  mat.map = map
  mat.alphaMap = alphaMap
  uniforms.uJet.value.set(jet.x0, jet.x1, jet.y, jet.reach)
  useFrame(() => { uniforms.uFlick.value = plumeFlicker(performance.now() / 1000) * plumeLevel.value })
  return mat
}

/** Shakes this layer's camera with the engine, in step with the plume's canvas. */
function PadShake({ px }: { px: number }) {
  const { camera } = useThree()
  const calm = useMemo(calmMotion, [])
  useFrame(() => {
    if (calm) return
    const [x, y] = plumeShake(performance.now() / 1000)
    camera.position.x = -x * px * 0.6
    camera.position.y = -y * px * 0.6
  })
  return null
}

function Range() {
  const { size } = useThree()
  const W = size.width
  const H = size.height
  const { ox, oy, s } = simLayout(W, H, SIM_BOX)
  const ground = oy + R_CHAMBER * s + 0.27 * s
  const depth = Math.max(400, (H - ground) / Math.sin(TILT) + 80)
  const { map, alpha } = useFloorTexture(W, ox, s, depth)
  useEffect(() => () => { map.dispose(); alpha.dispose() }, [map, alpha])

  const toWorld = (x: number, y: number) => [x - W / 2, H / 2 - y] as const
  const [gx, gy] = toWorld(W / 2, ground)
  const [jx, jy] = toWorld(ox + X_EXIT * s, oy)
  const pad = usePadMaterial(map, alpha, { x0: jx, x1: jx + 1.9 * s, y: jy, reach: s })

  // the rocket scales with the panel, but never past a sensible size
  const rocketScale = THREE.MathUtils.clamp(W / 1440, 0.45, 1.15)

  return (
    <>
      <Environment />
      <ambientLight intensity={0.35} color="#8fa8c8" />
      <directionalLight position={[-400, 900, 800]} intensity={1.6} color="#e8eef8" />
      <PadShake px={(EXIT_D * s) / 92} />
      <PlumeLights ox={ox} oy={oy} s={s} />
      <group position={[gx, gy, 0]} rotation={[TILT, 0, 0]}>
        <mesh position={[0, 0, depth / 2]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={-1} material={pad}>
          <planeGeometry args={[W * 3, depth]} />
        </mesh>
        <GuidedRocket
          position={[W * 0.16, 24 * rocketScale + 17 * rocketScale, depth * 0.52]}
          rotation={[0, -0.32, 0]}
          scale={rocketScale}
        />
      </group>
    </>
  )
}

// phones: the panel's copy sits over the lower half of the card
const MOBILE_FADE = "linear-gradient(to bottom, #000 0%, #000 46%, rgba(0,0,0,0.4) 64%, rgba(0,0,0,0.12) 76%, transparent 88%)"

export function RocketRange() {
  const active = useOnScreenActive()
  const mobile = useIsMobile()
  // phones: just the engine firing down the card, no range overlay
  if (mobile)
    return (
      <div style={{ position: "absolute", inset: 0, background: `#${PANEL_BG}` }}>
        <PlumeCard
          key="vertical"
          vertical
          active={active}
          // the injector clear of the header bar, the exit a seventh of the
          // card's width across, so a few shock cells fit above the copy
          exitX={0.57}
          exitD={0.145}
          background={PANEL_BG}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            // the plume fades out behind the heading and is gone before the
            // tagline, so the copy over it stays readable
            maskImage: MOBILE_FADE,
            WebkitMaskImage: MOBILE_FADE,
          }}
        />
      </div>
    )
  return (
    <div style={{ position: "absolute", inset: 0, background: `#${PANEL_BG}` }}>
      <PlumeCard
        active={active}
        // the exit plane and its diameter where the pad's markings and lights expect them
        exitX={X_EXIT / 3}
        exitD={EXIT_D / 3}
        background={PANEL_BG}
        style={{
          position: "absolute",
          left: `${SIM_BOX.left * 100}%`,
          top: `${SIM_BOX.top * 100}%`,
          width: `${SIM_BOX.width * 100}%`,
          height: `${SIM_BOX.height * 100}%`,
          // at wide aspects the plume's glow overflows the box; feather it out
          maskImage: "linear-gradient(to bottom, transparent 0%, #000 12%, #000 82%, transparent 100%)",
          WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, #000 12%, #000 82%, transparent 100%)",
        }}
      />
      <Canvas
        orthographic
        frameloop={active ? "always" : "demand"}
        dpr={[1, 1.25]}
        camera={{ position: [0, 0, 3000], zoom: 1, near: 1, far: 8000 }}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        onCreated={({ gl }) => {
          fastShaders(gl)
          gl.toneMapping = THREE.AgXToneMapping
          gl.toneMappingExposure = 1.2
        }}
      >
        <Range />
        <Prewarm />
      </Canvas>
    </div>
  )
}

export default RocketRange
