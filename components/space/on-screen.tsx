"use client"

import { createContext, useContext, useEffect, useRef, useState } from "react"
import { observeVisibility } from "@/lib/canvas"

/**
 * Two-stage mounting for the heavy card visuals.
 *
 *   near    within a screen of the viewport (`ahead` screens, if given): mount, but only once the
 *           browser is idle, so the work (model decode, shader compile, the
 *           solver's warm-up) lands while the reader is still on the previous
 *           card instead of in the frames they scroll through;
 *   active  actually on screen: children should animate. While mounted but
 *           not active they render at most a frame and then sit idle.
 *
 * Anything further than a screen away is unmounted, dropping its WebGL
 * context and GPU memory entirely, unless `keep` is set: then a visual stays
 * mounted once it has loaded and only stops rendering off screen (its own
 * `active` handling), for visuals that are slow to rebuild, so coming back to
 * them is instant.
 */
const Active = createContext(true)

/** True while the enclosing `OnScreen` is in the viewport. */
export const useOnScreenActive = () => useContext(Active)

export function OnScreen({
  children,
  className,
  keep = false,
  ahead = 1,
}: {
  children: React.ReactNode
  className?: string
  keep?: boolean
  ahead?: number
}) {
  const box = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [active, setActive] = useState(false)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const offNear = observeVisibility(el, setNear, `${ahead * 100}% 0px`)
    const offActive = observeVisibility(el, setActive, "0px")
    return () => { offNear(); offActive() }
  }, [ahead])

  useEffect(() => {
    if (!near) {
      if (!keep) setMounted(false)
      return
    }
    // mount in idle time; if the card is already on screen, don't wait
    if (active) {
      setMounted(true)
      return
    }
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
    if (ric) {
      const id = ric(() => setMounted(true), { timeout: 1200 })
      return () => (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id)
    }
    const t = setTimeout(() => setMounted(true), 200)
    return () => clearTimeout(t)
  }, [near, active, keep])

  return (
    <div ref={box} className={className} style={{ position: "absolute", inset: 0 }}>
      <Active.Provider value={active}>{mounted ? children : null}</Active.Provider>
    </div>
  )
}
