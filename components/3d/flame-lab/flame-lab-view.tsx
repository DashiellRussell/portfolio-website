"use client"

import { useEffect, useRef, useState } from "react"

import type { FlameLab, FlameLabStats, Preset, Proto } from "./flame-lab"
import { JET_DEFAULT, JET_RANGE, clampJet, jetDerived, type JetParams } from "./jet"

const PROTOS: { id: Proto; label: string; note: string }[] = [
  { id: "A", label: "A: real shocks", note: "compressible solver near the nozzle, gas solver downstream" },
  { id: "B", label: "B: game VFX", note: "one gas solver, diamonds drawn on the flow" },
]
const PRESETS: Preset[] = ["kerolox", "methalox", "hydrolox"]

/** A's exit-state sliders, and their URL parameters (`?mach=1.6&p=1.5&t=6&r=0.05`). */
const JET_SLIDERS: { key: keyof JetParams; q: string; label: string; step: number; hint: string }[] = [
  { key: "mach", q: "mach", label: "Exit Mach", step: 0.05, hint: "lower: shorter shock cells, more of them" },
  { key: "pressure", q: "p", label: "Exit / ambient pressure", step: 0.05, hint: "away from 1: stronger shocks (above 1 the plume balloons, below it pinches)" },
  { key: "temp", q: "t", label: "Exit / ambient temperature", step: 0.1, hint: "hotter: brighter, faster gas" },
  { key: "radius", q: "r", label: "Nozzle radius", step: 0.005, hint: "smaller: shorter shock cells, more of them" },
]
/** Starting points for the sliders. */
const JET_LOOKS: { label: string; jet: JetParams }[] = [
  { label: "Default", jet: JET_DEFAULT },
  { label: "Many shocks", jet: { mach: 1.5, pressure: 1.7, temp: 6, radius: 0.055 } },
  { label: "Sea-level booster", jet: { mach: 2.6, pressure: 0.8, temp: 6.5, radius: 0.1 } },
]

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
  const [jet, setJet] = useState<JetParams>(JET_DEFAULT)

  useEffect(() => {
    const q = new URLSearchParams(location.search)
    const p0 = (q.get("proto") === "B" ? "B" : "A") as Proto
    const s0 = (PRESETS.includes(q.get("preset") as Preset) ? q.get("preset") : "kerolox") as Preset
    const j0 = clampJet({
      ...JET_DEFAULT,
      ...Object.fromEntries(JET_SLIDERS.filter((s) => q.has(s.q)).map((s) => [s.key, Number(q.get(s.q))]).filter(([, v]) => Number.isFinite(v))),
    })
    setProto(p0)
    setPreset(s0)
    setJet(j0)
    let cancelled = false
    let timer = 0
    if (!("gpu" in navigator)) {
      setError("This lab needs WebGPU (Chrome, Edge, Safari 26+ or Firefox 141+).")
      return
    }
    import("./flame-lab")
      .then(({ startFlameLab }) => startFlameLab(canvasRef.current!, { proto: p0, preset: s0, jet: j0 }))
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
  const changeJet = (p: Partial<JetParams>) => {
    const next = clampJet({ ...jet, ...p })
    setJet(next)
    labRef.current?.setJet(next)
    // keep the URL shareable
    const q = new URLSearchParams(location.search)
    for (const s of JET_SLIDERS) q.set(s.q, String(next[s.key]))
    history.replaceState(null, "", `${location.pathname}?${q}`)
  }
  const info = jetDerived(jet).info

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
      {proto === "A" && (
        <div className="mt-6 rounded-xl border border-[var(--border)] p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-sm font-medium">Engine</span>
            {JET_LOOKS.map((l) => (
              <button key={l.label} onClick={() => changeJet(l.jet)} className="rounded-full border border-[var(--border)] px-3 py-1 text-xs">
                {l.label}
              </button>
            ))}
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {JET_SLIDERS.map((s) => (
              <label key={s.key} className="block text-sm">
                <span className="flex justify-between">
                  <span>{s.label}</span>
                  <span className="font-mono text-xs text-[var(--muted-foreground)]">{jet[s.key].toFixed(s.step < 0.01 ? 3 : 2)}</span>
                </span>
                <input
                  type="range"
                  min={JET_RANGE[s.key][0]}
                  max={JET_RANGE[s.key][1]}
                  step={s.step}
                  value={jet[s.key]}
                  onChange={(e) => changeJet({ [s.key]: Number(e.target.value) })}
                  className="mt-1 w-full accent-[var(--primary)]"
                />
                <span className="text-xs text-[var(--muted-foreground)]">{s.hint}</span>
              </label>
            ))}
          </div>
          <p className="mt-4 font-mono text-xs text-[var(--muted-foreground)]">
            fully expanded Mach {info.mj.toFixed(2)} · shock cell {info.cellL.toFixed(2)} units · about {info.cells.toFixed(1)} cells in the shock window
          </p>
        </div>
      )}
      <p className="mt-2 font-mono text-xs text-[var(--muted-foreground)]">
        {stats
          ? `${stats.fps} fps · encode ${stats.encodeMs.toFixed(2)} ms · ${stats.cfdSteps} shock steps + ${stats.gasSteps} gas steps a frame · ${stats.mcells.toFixed(0)} M cell updates/s`
          : "starting…"}
      </p>
    </div>
  )
}
