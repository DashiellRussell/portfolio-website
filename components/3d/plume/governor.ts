/**
 * Picks the flame's render scale from how frames actually arrive.
 *
 * The flame is the only pass whose cost matters, and it is soft enough to
 * render small, so a GPU that can't keep up gets fewer flame pixels rather
 * than fewer frames. It steps down until frames fit and stays there (going
 * back up would mean finding out the hard way, over and over, that it didn't
 * fit). If a step doesn't make frames any faster, the flame wasn't what held
 * them up (a phone capped at 30 fps to save power, a busy page): it takes the
 * step back and leaves the picture alone.
 */
const SCALES = [0.72, 0.58, 0.46, 0.36, 0.28]
/** Frames per verdict, and how many right after a change (allocation, caches) don't count. */
const WINDOW = 45
const SKIP = 12
const GOAL_MS = 1000 / 60

/** Survives remounts: a device that needed a smaller flame will need it next time too. */
let level = 0
let settled = false

export function createGovernor() {
  let times: number[] = []
  let skip = SKIP
  let bad = 0
  /** The scale and frame time before the last step down, until it has proved itself. */
  let before: { level: number; mean: number } | null = null

  const reset = () => {
    times = []
    skip = SKIP
    bad = 0
  }

  return {
    scale: () => SCALES[level],
    /** Two steps down or more: the full-resolution pass should shrink as well. */
    struggling: () => level >= 2,
    reset,
    /** One presented frame's interval in ms; true when the scale just changed. */
    frame(ms: number): boolean {
      // a hidden tab or a page stall is no verdict on the GPU
      if (ms > 250) {
        reset()
        return false
      }
      if (settled) return false
      if (skip > 0) {
        skip--
        return false
      }
      times.push(ms)
      if (times.length < WINDOW) return false
      const mean = times.reduce((a, b) => a + b, 0) / WINDOW
      times = []
      if (before && mean > before.mean * 0.92) {
        level = before.level
        settled = true
        before = null
        return true
      }
      before = null
      // over 60 Hz is a bonus, not a reason to blur the flame
      bad = mean > GOAL_MS * 1.18 ? bad + 1 : 0
      if (bad < 2 || level === SCALES.length - 1) return false
      before = { level, mean }
      level = Math.min(SCALES.length - 1, level + (mean > GOAL_MS * 2 ? 2 : 1))
      reset()
      return true
    },
  }
}
