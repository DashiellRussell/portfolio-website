"use client"

import { useEffect, useRef, useState } from "react"

import type { FlameLab, Preset } from "./flame-lab/flame-lab"
import { NozzleSim } from "./nozzle-sim"

/**
 * The rocket card's flame: the flame lab's prototype A (a compressible shock
 * window behind the nozzle feeding a gas solver, see `flame-lab/`), methalox
 * by default; a click on the card switches between methalox and kerolox.
 *
 * Drawn on a transparent canvas with the nozzle exit pinned where the range
 * overlay expects the engine (`exitX`, `unitsPerWidth`: the old sim's exit
 * plane a sixth of the way across, at its exit diameter). Falls back to the
 * old nozzle sim (and its WebGL page) where WebGPU isn't available.
 *
 * `vertical` (phones): the engine at the top firing down the card, `exitX`
 * then being the exit's distance from the top in canvas widths and
 * `unitsPerWidth` the width across the jet; the solver runs lighter there.
 */
export function FlameCard({
  style,
  active = true,
  exitX,
  unitsPerWidth,
  vertical = false,
}: {
  style?: React.CSSProperties
  active?: boolean
  exitX: number
  unitsPerWidth: number
  vertical?: boolean
}) {
  const [failed, setFailed] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const lab = useRef<FlameLab | null>(null)
  const latest = useRef(active)

  useEffect(() => {
    const el = canvas.current
    if (!el || failed) return
    if (!("gpu" in navigator) || new URLSearchParams(location.search).get("nozzle") === "webgl") {
      setFailed(true)
      return
    }
    let cancelled = false
    // loaded with the card, so pages without it never download vgpu
    import("./flame-lab/flame-lab")
      .then(({ startFlameLab }) => startFlameLab(el, { proto: "A", preset: "methalox", anchor: { exitX, unitsPerWidth }, transparent: true, vertical, lite: vertical }))
      .then((l) => {
        if (cancelled) return l.dispose()
        lab.current = l
        l.setActive(latest.current)
        ;(window as unknown as { __flameCard?: FlameLab }).__flameCard = l
      })
      .catch((err) => {
        console.warn("[flame] WebGPU flame unavailable, falling back to the nozzle sim", err)
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
      lab.current?.dispose()
      lab.current = null
    }
  }, [failed, exitX, unitsPerWidth, vertical])

  useEffect(() => {
    latest.current = active
    lab.current?.setActive(active)
  }, [active])

  // The pointer is a probe in the flow, and a click switches propellant. The
  // canvas sits under the card's copy and never sees events itself, so follow
  // the pointer on the window, in the canvas's own CSS px.
  useEffect(() => {
    if (!active || failed) return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const local = (x: number, y: number) => {
      const r = canvas.current?.getBoundingClientRect()
      return r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? { x: x - r.left, y: y - r.top } : null
    }
    const onMove = (e: PointerEvent) => e.pointerType !== "touch" && lab.current?.pointer(local(e.clientX, e.clientY))
    const onTouch = (e: TouchEvent) => {
      const t = e.touches[0]
      if (t) lab.current?.pointer(local(t.clientX, t.clientY))
    }
    const off = () => lab.current?.pointer(null)
    const onClick = (e: MouseEvent) => {
      const l = lab.current
      if (!l || !local(e.clientX, e.clientY)) return
      // links and controls in the card keep their own clicks
      if ((e.target as Element | null)?.closest("a, button, input, select, textarea, [role='button']")) return
      const next: Preset = l.preset() === "methalox" ? "kerolox" : "methalox"
      l.setPreset(next)
    }
    window.addEventListener("pointermove", onMove, { passive: true })
    window.addEventListener("touchstart", onTouch, { passive: true })
    window.addEventListener("touchmove", onTouch, { passive: true })
    window.addEventListener("touchend", off, { passive: true })
    window.addEventListener("touchcancel", off, { passive: true })
    window.addEventListener("click", onClick)
    document.addEventListener("pointerleave", off)
    return () => {
      off()
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("touchstart", onTouch)
      window.removeEventListener("touchmove", onTouch)
      window.removeEventListener("touchend", off)
      window.removeEventListener("touchcancel", off)
      window.removeEventListener("click", onClick)
      document.removeEventListener("pointerleave", off)
    }
  }, [active, failed])

  if (failed) return <NozzleSim style={style} active={active} vertical={vertical} />
  return <canvas ref={canvas} aria-hidden="true" data-flame-card="" style={{ display: "block", pointerEvents: "none", ...style }} />
}

export default FlameCard
