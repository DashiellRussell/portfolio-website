"use client"

import { useEffect, useRef, useState } from "react"

import type { Plume } from "./plume"

/** From arriving at the card to ignition, ms. */
const LIGHT_AFTER = 1000

/**
 * The rocket card's engine and flame (see `plume.ts`), filling its box.
 *
 * `exitX` / `exitD` pin the nozzle where the range overlay expects it: the
 * exit plane's distance from the left edge (from the top when `vertical`) and
 * the exit diameter, both in canvas widths.
 *
 * The engine sits cold until the card has mostly filled the screen, and lights
 * a second later, on every visit. It swings to point at the pointer, which is
 * an obstacle where it meets the flow; a click on the card shuts the engine
 * down and relights it on the other propellant (methalox / kerolox). Browsers without WebGL2 get a still of the same render.
 */
export function PlumeCard({
  style,
  active = true,
  exitX,
  exitD,
  background,
  vertical = false,
}: {
  style?: React.CSSProperties
  active?: boolean
  exitX: number
  exitD: number
  /** The page colour behind the plume, as six hex digits. */
  background: string
  vertical?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const plume = useRef<Plume | null>(null)
  const latest = useRef(active)
  const arrived = useRef(false)
  const [failed, setFailed] = useState(false)
  // bumped when the browser takes the GPU context away, to start over with a new canvas
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const el = box.current
    if (!el || failed) return
    let cancelled = false
    let retry = 0
    // a fresh canvas per run: one whose context was released can't be used again
    const canvas = document.createElement("canvas")
    canvas.style.cssText = "display:block;width:100%;height:100%"
    el.appendChild(canvas)
    const rgb = [0, 2, 4].map((i) => parseInt(background.slice(i, i + 2), 16) / 255) as [number, number, number]
    import("./plume")
      .then(({ startPlume }) =>
        cancelled
          ? null
          : startPlume(canvas, {
              exitX,
              exitD,
              vertical,
              background: rgb,
              onLost: () => {
                if (attempt < 3) retry = window.setTimeout(() => setAttempt((n) => n + 1), 500)
                else setFailed(true)
              },
            })
      )
      .then((p) => {
        if (!p) return
        if (cancelled) return p.dispose()
        plume.current = p
        p.setActive(latest.current)
        if (arrived.current) p.lightIn(LIGHT_AFTER)
        ;(window as unknown as { __plume?: Plume }).__plume = p
      })
      .catch((err) => {
        if (cancelled) return
        console.warn("[plume] falling back to a still", err)
        setFailed(true)
      })
    return () => {
      cancelled = true
      clearTimeout(retry)
      plume.current?.dispose()
      plume.current = null
      canvas.remove()
    }
  }, [failed, attempt, exitX, exitD, vertical, background])

  useEffect(() => {
    latest.current = active
    plume.current?.setActive(active)
  }, [active])

  // `active` starts with the first sliver of the card; arriving means at least
  // half of it is in view, or it takes up half the screen.
  useEffect(() => {
    const el = box.current
    if (!el || !active) return
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1]
        const here = e.intersectionRatio >= 0.5 || e.intersectionRect.height >= 0.5 * (e.rootBounds?.height ?? window.innerHeight)
        if (here === arrived.current) return
        arrived.current = here
        plume.current?.lightIn(here ? LIGHT_AFTER : null)
      },
      { threshold: Array.from({ length: 21 }, (_, i) => i / 20) }
    )
    io.observe(el)
    return () => {
      io.disconnect()
      arrived.current = false
    }
  }, [active])

  // The canvas sits under the card's copy and never sees events itself, so
  // follow the pointer on the window, in the canvas's own CSS px.
  useEffect(() => {
    if (!active || failed) return
    const local = (x: number, y: number) => {
      const r = box.current?.getBoundingClientRect()
      return r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? { x: x - r.left, y: y - r.top } : null
    }
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const onMove = (e: PointerEvent) => !still && e.pointerType !== "touch" && plume.current?.pointer(local(e.clientX, e.clientY))
    const onTouch = (e: TouchEvent) => {
      const t = e.touches[0]
      if (t && !still) plume.current?.pointer(local(t.clientX, t.clientY))
    }
    const off = () => plume.current?.pointer(null)
    const onClick = (e: MouseEvent) => {
      const p = plume.current
      if (!p || !local(e.clientX, e.clientY)) return
      // links and controls in the card keep their own clicks
      if ((e.target as Element | null)?.closest("a, button, input, select, textarea, [role='button']")) return
      p.setPropellant(p.propellant() === "methalox" ? "kerolox" : "methalox")
    }
    const passive = { passive: true }
    window.addEventListener("pointermove", onMove, passive)
    window.addEventListener("touchstart", onTouch, passive)
    window.addEventListener("touchmove", onTouch, passive)
    window.addEventListener("touchend", off, passive)
    window.addEventListener("touchcancel", off, passive)
    window.addEventListener("click", onClick)
    document.documentElement.addEventListener("pointerleave", off)
    return () => {
      off()
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("touchstart", onTouch)
      window.removeEventListener("touchmove", onTouch)
      window.removeEventListener("touchend", off)
      window.removeEventListener("touchcancel", off)
      window.removeEventListener("click", onClick)
      document.documentElement.removeEventListener("pointerleave", off)
    }
  }, [active, failed])

  return (
    <div ref={box} aria-hidden="true" data-plume="" style={{ pointerEvents: "none", ...style }}>
      {failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={vertical ? "/sims/plume-tall.webp" : "/sims/plume-wide.webp"} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: vertical ? "center top" : "left center" }} />
      ) : null}
    </div>
  )
}

export default PlumeCard
