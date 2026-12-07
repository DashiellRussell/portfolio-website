import type { Metadata } from "next"

import { FlameLabView } from "@/components/3d/flame-lab/flame-lab-view"

export const metadata: Metadata = {
  title: "Flame lab",
  description: "Two prototypes of the rocket-engine flame, compared on real GPUs.",
  // Internal tool — should never surface in search.
  robots: { index: false, follow: false },
}

/**
 * Internal comparison of two rebuilt flames (not linked from the site).
 * Move the pointer through the plume to disturb it.
 */
export default function FlameLabPage() {
  return (
    <div className="container-page pb-32 pt-40">
      <p className="label label-accent mb-4">Lab</p>
      <h1 className="display mb-6">Rocket flame</h1>
      <p className="mb-8 max-w-2xl leading-relaxed text-[var(--muted-foreground)]">
        Two ways to rebuild the nozzle card's flame. A solves real compressible flow near the nozzle, so its shock diamonds
        are the solver&apos;s own shocks; B is a game-style gas solver with the diamonds drawn on the flow. Both simulate the
        whole plume, not a mirrored half, so the pointer disturbs one side only. Move it through the flame.
      </p>
      <FlameLabView />
    </div>
  )
}
