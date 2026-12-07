/**
 * Frame pacing for the live solver: hold the display's refresh rate and let
 * the simulation, not the frame rate, give way.
 *
 * Games with a heavy simulation fix the frame rate and budget the work to fit
 * it (dynamic resolution, variable simulation rate) instead of letting frames
 * drop. Here the work is solver steps, so the pacer:
 *
 *  - runs the sim on the wall clock: at most `maxRate` steps per second,
 *    whatever the display's refresh rate, with the fractional step carried to
 *    the next frame, so a 120 Hz screen doesn't run the plume twice as fast;
 *  - finds the refresh interval from the frames themselves (a low percentile
 *    of recent intervals: dropped frames only ever make an interval longer);
 *  - climbs fast until the first sign of trouble (like TCP's slow start: half
 *    again every 100 ms of clean frames), so a fast GPU is at full speed
 *    within a fraction of a second;
 *  - then backs the step rate off multiplicatively as soon as frames drop or
 *    GPU work starts to queue up (frames submitted but unfinished: the early
 *    sign, a frame or two before the display misses one), and probes back up
 *    slowly after a clean stretch, more slowly still near the rate that last
 *    failed, so it settles just under what the GPU can hold instead of sawing
 *    through it.
 *
 * Pure logic, so it can be tested without a GPU.
 */

export interface Pacer {
  /**
   * Solver steps for this frame.
   * @param dtMs    time since the last frame
   * @param behind  GPU work is piling up: more than a frame's worth submitted and unfinished
   * @param maxRate steps per second the sim needs to run in real time
   */
  frame(dtMs: number, behind: boolean, maxRate: number): number
  /** Steps per second the pacer currently allows. */
  readonly rate: number
  /** Estimated display refresh interval, ms. */
  readonly refreshMs: number
  /** Forget the history (the card went off screen, the tier changed). */
  reset(): void
}

export interface PacerOptions {
  /** Steps per second to start from. */
  initialRate: number
  /** Never fewer than this per frame, so the flow always moves. */
  minPerFrame?: number
  /** Never more than this per frame, whatever the clock says. */
  maxPerFrame?: number
}

const WINDOW = 32
/** Back off by at least this much; more when frames came in much later than the refresh. */
const BACKOFF = 0.8
const BACKOFF_MIN = 0.25
/** About two frames' latency: a cut needs that long to show in the frame times. */
const COOLDOWN_MS = 150
/** Slow start: until a rate has failed once, grow by half every 100 ms of clean frames. */
const START_MS = 100
const START_STEP = 1.5
/** Then: clean time before probing up, and by how much. */
const PROBE_AFTER_MS = 1000
const PROBE_STEP = 1.08
/** Within this fraction of the last rate that dropped frames, probe four times less often. */
const NEAR_CEILING = 0.92

export function createPacer(opts: PacerOptions): Pacer {
  const minPerFrame = opts.minPerFrame ?? 2
  const maxPerFrame = opts.maxPerFrame ?? 240
  let rate = opts.initialRate
  let ceiling = Infinity
  /** Slow start is over: frames have dropped at least once. */
  let failed = false
  let carry = 0
  let intervals: number[] = []
  let refreshMs = 1000 / 60
  let cleanMs = 0
  let sinceBackoffMs = Infinity
  let drops = 0
  let worstMs = 0

  const estimateRefresh = () => {
    if (intervals.length < 8) return
    const sorted = [...intervals].sort((a, b) => a - b)
    refreshMs = Math.min(1000 / 30, Math.max(1000 / 144, sorted[Math.floor(sorted.length * 0.2)]!))
  }

  return {
    get rate() {
      return rate
    },
    get refreshMs() {
      return refreshMs
    },
    reset() {
      carry = 0
      intervals = []
      cleanMs = 0
      drops = 0
      worstMs = 0
      sinceBackoffMs = Infinity
    },
    frame(dtMs, behind, maxRate) {
      if (!(dtMs > 0)) dtMs = refreshMs
      // a hidden tab or a long hitch is not a frame interval
      if (dtMs < 250) {
        intervals.push(dtMs)
        if (intervals.length > WINDOW) intervals.shift()
        estimateRefresh()
      }

      const dropped = dtMs > refreshMs * 1.5
      sinceBackoffMs += dtMs
      if (dropped || behind) {
        drops++
        worstMs = Math.max(worstMs, dtMs)
        cleanMs = 0
      } else {
        cleanMs += dtMs
      }
      // two bad frames close together, not one stray hitch (GC, a scroll)
      if (drops >= 2 && sinceBackoffMs > COOLDOWN_MS) {
        ceiling = rate
        failed = true
        // Vsync rounds a frame that just missed up to two intervals, so only
        // frames later than that say how far over budget the work is: one that
        // took four intervals needs about a third of the work.
        rate *= Math.max(BACKOFF_MIN, Math.min(BACKOFF, refreshMs / Math.max(1, worstMs - refreshMs)))
        drops = 0
        worstMs = 0
        sinceBackoffMs = 0
      }
      if (cleanMs > 4 * PROBE_AFTER_MS) {
        drops = 0
        worstMs = 0
      }
      const starting = !failed
      const probeAfter = starting ? START_MS : rate * PROBE_STEP > ceiling * NEAR_CEILING ? 4 * PROBE_AFTER_MS : PROBE_AFTER_MS
      if (cleanMs > probeAfter) {
        rate *= starting ? START_STEP : PROBE_STEP
        cleanMs = 0
        // a ceiling that held this long was a passing load, not the GPU's limit
        if (rate > ceiling) ceiling = Infinity
      }
      rate = Math.min(Math.max(rate, minPerFrame * (1000 / refreshMs)), maxRate)

      // On the wall clock, but a late frame earns no catch-up steps: those would
      // make the next frame late too. When frames drop, the sim slows instead.
      const due = (rate * Math.min(dtMs, refreshMs)) / 1000 + carry
      const n = Math.min(maxPerFrame, Math.max(minPerFrame, Math.floor(due)))
      carry = Math.min(1, Math.max(0, due - n))
      return n
    },
  }
}
