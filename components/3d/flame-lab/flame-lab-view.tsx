"use client"

import { useEffect, useRef, useState } from "react"

import type { FlameLab, FlameLabStats, Preset, Proto } from "./flame-lab"

const PROTOS: { id: Proto; label: string; note: string }[] = [
  { id: "A", label: "A: real shocks", note: "compressible solver near the nozzle, gas solver downstream" },
  { id: "B", label: "B: game VFX", note: "one gas solver, diamonds drawn on the flow" },
]
const PRESETS: Preset[] = ["kerolox", "methalox", "hydrolox"]

/**
 * The flame lab's canvas and controls. `?proto=B&preset=methalox` pick the
 * starting state; the page exposes the controller as `window.__flameLab` for
 * headless checks.
 */
export function FlameLabView() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const labRef = useRef<FlameLab | null>(null)
  const [proto, setProto] = useState<Proto>("A")
  const [preset, setPreset] = useState<Preset>("kerolox")
  const [stats, setStats] = useState<FlameLabStats | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const q = new URLSearchParams(location.search)
    const p0 = (q.get("proto") === "B" ? "B" : "A") as Proto
    const s0 = (PRESETS.includes(q.get("preset") as Preset) ? q.get("preset") : "kerolox") as Preset
    setProto(p0)
    setPreset(s0)
    let cancelled = false
    let timer = 0
    if (!("gpu" in navigator)) {
      setError("This lab needs WebGPU (Chrome, Edge, Safari 26+ or Firefox 141+).")
      return
    }
    import("./flame-lab")
      .then(({ startFlameLab }) => startFlameLab(canvasRef.current!, { proto: p0, preset: s0 }))
      .then((lab) => {
        if (cancelled) return lab.dispose()
        labRef.current = lab
        ;(window as unknown as { __flameLab: FlameLab }).__flameLab = lab
        timer = window.setInterval(() => setStats(lab.stats()), 500)
      })
      .catch((e) => {
        const err = e as { detail?: unknown; cause?: unknown }
        const cause = err.cause as { message?: string } | undefined
        const text = [String(e), JSON.stringify(err.detail ?? ""), cause?.message ?? String(cause ?? "")].join(" ")
        console.error(e, err.detail, err.cause)
        setError(String(e))
        ;(window as unknown as { __flameLabErr: string }).__flameLabErr = text
      })
    return () => {
      cancelled = true
      clearInterval(timer)
      labRef.current?.dispose()
      labRef.current = null
    }
  }, [])

  const pick = (p: Proto) => {
    setProto(p)
    labRef.current?.setProto(p)
  }
  const pickPreset = (p: Preset) => {
    setPreset(p)
    labRef.current?.setPreset(p)
  }

  return (
    <div>
      <div className="relative w-full overflow-hidden rounded-xl border border-[var(--border)] bg-black" style={{ aspectRatio: "960 / 400" }}>
        <canvas
          ref={canvasRef}
          className="block h-full w-full touch-none"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            labRef.current?.pointer({ x: e.clientX - r.left, y: e.clientY - r.top })
          }}
          onPointerLeave={() => labRef.current?.pointer(null)}
        />
        {error && <p className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-white/80">{error}</p>}
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-2">
        {PROTOS.map((p) => (
          <button
            key={p.id}
            onClick={() => pick(p.id)}
            className={`rounded-full border px-4 py-1.5 text-sm ${proto === p.id ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]" : "border-[var(--border)]"}`}
          >
            {p.label}
          </button>
        ))}
        <span className="mx-2 h-5 w-px bg-[var(--border)]" />
        {PRESETS.map((p) => (
          <button
            key={p}
            onClick={() => pickPreset(p)}
            className={`rounded-full border px-4 py-1.5 text-sm capitalize ${preset === p ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]" : "border-[var(--border)]"}`}
          >
            {p}
          </button>
        ))}
      </div>
      <p className="mt-3 text-sm text-[var(--muted-foreground)]">{PROTOS.find((p) => p.id === proto)?.note}</p>
      <p className="mt-2 font-mono text-xs text-[var(--muted-foreground)]">
        {stats
          ? `${stats.fps} fps · encode ${stats.encodeMs.toFixed(2)} ms · ${stats.cfdSteps} shock steps + ${stats.gasSteps} gas steps a frame · ${stats.mcells.toFixed(0)} M cell updates/s`
          : "starting…"}
      </p>
    </div>
  )
}
