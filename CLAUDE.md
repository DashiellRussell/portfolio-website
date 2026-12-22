# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a Next.js 15 portfolio website for Dashiell Russell (Mechatronics Engineering & Physics). It's a single-page application showcasing an all-rounder skill set spanning both hardware and software domains - including robotics, PCB design, embedded systems, and full-stack web development. The site uses TypeScript, React 18, and Tailwind CSS 4 with shadcn/ui components, featuring vibrant blue/cyan color accents.

## Development Commands

```bash
# Start development server (runs on http://localhost:3000)
npm run dev

# Build for production
npm run build

# Start production server
npm start

# Run linter
npm run lint
```

## Architecture

### App Router Structure (Next.js 15)
- **Single-page layout**: `app/page.tsx` renders all sections in sequence
- **Root layout**: `app/layout.tsx` sets up fonts (Geist), theme provider (dark mode by default), and Vercel Analytics
- **API routes**: `app/api/contact/route.ts` handles contact form submissions via nodemailer

### Component Organization

**Page Sections** (`components/sections/`):
- All sections follow the pattern: `[name]-section.tsx`
- Sections are imported and rendered in order in `app/page.tsx`:
  1. HeroSection
  2. AboutSection
  3. SkillsSection
  4. ProjectsSection
  5. ExperienceSection
  6. TestimonialsSection
  7. ContactSection

**Layout Components** (`components/`):
- `navigation.tsx` - Main navigation bar
- `footer.tsx` - Site footer
- `theme-provider.tsx` - next-themes wrapper for dark/light mode
- `theme-toggle.tsx` - Theme switcher component

**UI Components** (`components/ui/`):
- shadcn/ui components (56+ components)
- Radix UI primitives with custom styling
- All use the "new-york" style variant
- Configured via `components.json`

### Styling System

- **Tailwind CSS 4** with PostCSS
- **CSS Variables**: Theme tokens defined in `app/globals.css` using OKLCH color space
- **Dark mode**: Implemented via `next-themes` with class-based switching
- **Animation**: Uses `tw-animate-css` package
- **Utility function**: `lib/utils.ts` exports `cn()` for className merging (clsx + tailwind-merge)

### Path Aliases

Configured in `tsconfig.json` and `components.json`:
```typescript
"@/*" -> "./*"           // Root-level imports
"@/components" -> "./components"
"@/lib" -> "./lib"
"@/hooks" -> "./hooks"
"@/components/ui" -> "./components/ui"
```

### Email Contact Form

The site shows no email address or phone number. The contact form (`components/space/contact-section.tsx`) submits to `/api/contact`, which:
- Sends through Resend (`resend` package) as one batch: the enquiry to me (reply-to the visitor) and a confirmation to the visitor
- Requires environment variables (not committed to repo):
  - `RESEND_API_KEY`
  - `EMAIL_TO` (where enquiries land)
  - `EMAIL_FROM` (an address on a domain verified in Resend)
- See `EMAIL_SETUP.md`

### Key Dependencies

- **Framework**: Next.js 15.2.4 (App Router)
- **UI Library**: Radix UI primitives + shadcn/ui
- **Styling**: Tailwind CSS 4, Framer Motion for animations
- **Forms**: react-hook-form + zod for validation
- **Icons**: lucide-react
- **Theme**: next-themes
- **Analytics**: @vercel/analytics

### Rocket plume (WebGL2)

The rocket card's engine and flame (`components/3d/plume/`, card in `components/3d/rocket-range.tsx`) use plain WebGL2, so every current browser gets the same picture. Nothing is simulated on the visitor's GPU:
- **Baked flow**: `scripts/bake-plume.mjs` solves the jet offline (steady axisymmetric Euler, MUSCL + HLLC, plus an eddy viscosity and a mixing scalar) at twelve throttle settings (`STATES`, exit pressure over ambient) and writes `public/sims/plume.bin` (gzipped half floats: pressure, temperature, exhaust fraction by x, r, state). The shock diamonds are the solver's own. Each state is stored stretched so its shock cells line up with the others', so blending two states moves the diamonds instead of cross-fading them; the shader applies the same warp. Not part of the build: rerun it (~10 min, all cores) only to change the jet (`--mach --angle --t --mix`; `--quick --out file` to preview in a minute) and commit the output. Its size, extent and warp are repeated in `plume.ts` (`FIELD_*`) and `shaders.ts` (`FIELD`).
- **Engine dynamics** (`burn.ts`, pure logic): ignition, throttle and gimbal over time. Gas keeps the pressure and heading it left the nozzle with, so `along()` turns the last moments into a table over distance (`uHistory`): thrust changes run down the jet and re-form the diamonds as they pass, and a gimballed plume follows with a slight lag. The jet should stay a stiff, straight, steadily widening column that leaves the frame: sway, gimbal and edge noise are kept small on purpose, and the shader spreads and slows the baked jet downstream so it never tapers to a point. Keep the running throttle below ~0.7: there the exhaust matches the air's pressure and the shocks vanish. The engine waits cold until the card mostly fills the screen and lights a second later, on every visit (`LIGHT_AFTER` in `plume-card.tsx`). Start-up (`start()`, `uStart`) lights near running pressure rather than sweeping up through the lowest states (one flat shock, solid white glow): a torn front runs out to full length at once, then the diamonds sharpen one after another from the nozzle outward.
- **Passes** (`plume.ts`, `shaders.ts`; units are exit diameters, exit plane at x = 0): flame ray march at reduced resolution → shutter blend → bloom → final (engine, cold vapour, ACES). The gas inside the bell is part of the flame pass, so the flame has no edge at the mouth. The engine is a signed-distance model traced once per layout, in strips across frames: the part that swings on the gimbal and the stand separately, each into two textures (its own light, the plume's light on it), then only turned and relit each frame.
- **Turbulence**: four layers of one tiling 3D noise texture displace the mean flow and unmix it. `SPEED` / `STRETCH` set how fast each convects; keep `SPEED / 60 * STRETCH` under half of the layer's shortest dominant wavelength or it strobes. The last layer is the long streaks that carry the sense of speed.
- **Shake and flicker** (`flicker.ts`) are functions of time shared with the three.js pad layer, so both canvases move and light up together, scaled by `plumeLevel` (how hard the engine burns now); off under `prefers-reduced-motion`.
- **Smoothness** (`governor.ts`): frames too slow → fewer flame pixels, one way, and it takes a step back if it didn't help. The site-wide Low tier also applies.
- The engine points at the pointer (within its gimbal limits), which is an obstacle in the flow (bow shock and wake); a click shuts down and relights on the other propellant (`LOOKS`: methalox / kerolox).
- No WebGL2 (or float targets): `public/sims/plume-wide.webp` / `plume-tall.webp`, stills of the same render.
- `window.__plume` has `stats()`, and `renderAt()` / `cold()` + `stepAt()` (from ignition) for headless checks (software WebGL works).

### WebGPU (vgpu)

The robot bench and the flame lab (`/lab/flame`, not linked from the site) render through Vercel's [vgpu](https://vgpu.sh) on WebGPU; the bench has a WebGL fallback:
- **Robot bench** (`components/3d/vgpu-three/`): `VgpuRenderer`, a three.js renderer drawn by vgpu. R3F, the models and the animation are unchanged; the `<Canvas gl>` factory in `robotics-bench.tsx` falls back to `WebGLRenderer` (or with `?bench=webgl`). It is slow to rebuild (renderer, models, procedural boards), so its `OnScreen` loads it two screens ahead and keeps it mounted once loaded (`keep`, `ahead={2}`), only pausing rendering off screen; the other cards still unmount when far away.

Follow the vgpu docs that ship with the package (`npx vgpu docs cat getting-started.md`, `performance-playbook`, `shipping-to-production`):
- `.wgsl` files are prepared at build time by the `wgslTurbopackRule()` in `next.config.mjs`; validate edits with `npx vgpu check <file>.wgsl`
- pre-warm pipelines (`compile()` / `compileAsync`), share frame-wide values through `uniforms(gpu)`, and record repeating draws into bundles; `set()` only what changed
- `?vgpu-debug` makes the bench render offscreen and exposes `window.__vgpuThree.readPixels()` for headless checks (headless Chromium's software WebGPU cannot present to a canvas)

Flame lab (`components/3d/flame-lab/`, page `/lab/flame`, noindex): two WebGPU prototypes of the rocket flame, side by side. The site's flame is the WebGL2 plume above; nothing else uses these. Both are planar (no axisymmetric mirroring) and share a Stable Fluids gas solver (MacCormack advection, afterburning, vorticity confinement, red-black SOR pressure) and an HDR pipeline (Planck blackbody LUT, CoD bloom with Karis average, AgX tonemap).
- **A** (`?proto=A`): a small compressible Euler window behind the nozzle exit (`cfd-step.wgsl`, HLLC + MUSCL) resolves real shock diamonds and bow shocks around the pointer, and drives the gas solver downstream.
- **B** (`?proto=B`): gas solver only; shock diamonds are procedural (Prandtl–Pack spacing) from advected material coordinates (`emit.wgsl`).
- A's exit state is live: Mach, pressure ratio, temperature and nozzle radius (`jet.ts`, sliders in the lab, `?mach=&p=&t=&r=`); the time step and solver speed follow from it (`jetDerived`), so it stays stable and moves at the same pace on screen. Lower Mach or a smaller nozzle gives shorter shock cells (Prandtl–Pack), so more of them.
- Depth: the slice is drawn as a round jet seen from the side (`depth-axis.wgsl` finds each column's axis and spread, `depth.wgsl` scales each texel by a smooth round-jet chord profile about it: core bright, edges faint). Only a multiplier, never moving light between texels: integrating each half along the line of sight left a hard line down the middle wherever the halves differed. Plus flicker advected downstream.
- Colour (`emit.wgsl`): blackbody glow scaled by gas density from the shock window (`shockPow` steepens it for the clean propellants, so shocks glow orange and expanded gas goes dark); band emission scales with the square root of the thermal brightness, so the hue follows heat; exhaust is told from merely heated air by its speed (`jetMaterial`).
- Engine (`scene.wgsl`): drawn in front of the flame as a lit body of revolution in fixed proportions (in exit radii, so it follows the radius slider): steel chamber with LOX frost (rime, sparkle, icicles), bronze regen-tube bell catching the plume's light, hot lip; colours are display-linear divided by the exposure. Frost follows screen gravity (`lat`/`fall`: -y in landscape, downstream in portrait): rime streaks, icicles (off the underside, or off the chamber's shoulder in portrait), flakes falling off the frosted engine, and cold vapour (`mist`). Its alpha makes it opaque on the card's transparent canvas.
- Options: `vertical` (portrait: the engine at the top firing down, `scene.wgsl`'s `down` swaps screen axes, the pointer mapping follows) and `lite` (1x canvas, 16 instead of 30 pressure sweeps), which the site's Low quality tier also switches on.
- Propellant presets kerolox / methalox / hydrolox (`?preset=`) set emissivities, exposure and the AgX look (power, saturation); `window.__flameLab` exposes `stats()`, `setJet()` and `debug.snapshot()` for headless checks.

Render quality (`components/3d/quality/`) follows vgpu's adaptive-quality guide; `frame-health.ts`, `quality.ts` and `quality-signals.ts` are copied from its example:
- every visitor starts High; GPU tier (detect-gpu, lazily imported), battery and presented-frame health can each ask for Low, once, site-wide; nothing upgrades automatically
- Low: the rocket plume takes 18 ray steps instead of 24 and fewer flame pixels; the bench renders at 1x instead of 1.5x
- `?quality=low` / `?quality=high` forces a tier
- `npm run dev` / `build` copy detect-gpu's benchmark tables into `public/gpu-benchmarks` (gitignored) so the tier lookup is same-origin

## Development Notes

### Adding New Sections
1. Create component in `components/sections/[name]-section.tsx`
2. Import and add to `app/page.tsx` in desired order
3. Sections should use semantic HTML (`<section id="...">`) for navigation anchors

### Adding UI Components
Use shadcn/ui CLI to add new components:
```bash
npx shadcn@latest add [component-name]
```
This respects the configuration in `components.json` (new-york style, path aliases, etc.)

### Theme Customization
- Modify CSS variables in `app/globals.css` (both `:root` and `.dark` selectors)
- Use OKLCH color format for all theme colors
- Current color scheme: Blue (250° hue) primary, Cyan/Teal (195° hue) accent
- The site defaults to dark theme (`defaultTheme="dark"` in layout.tsx)
- Button components include shadow/glow effects with color accents

### Content Focus
- Portfolio showcases both hardware and software projects
- Hardware: PCB design, robotics, embedded systems, IoT devices
- Software: Full-stack web development, React/Next.js applications
- Skills section organized into: Software, Hardware & Electronics, Robotics & Embedded
- Projects include mix of robotics, IoT, and web development work

### 3D Models (protected)
- Source GLBs live in `assets/models/` (not `public/`, so they are never served as-is). Both are meshopt-compressed; don't reintroduce Draco (drei's loader fetches its decoder from gstatic.com).
- `scripts/pack-models.mjs` (run by `predev`/`prebuild`) encrypts each with AES-256-GCM under a fresh key per build into `public/_m/<random>.bin` and writes `components/3d/models.generated.ts`. Both outputs are gitignored.
- `components/3d/protected-model.ts` (`useModel`, `preloadModel`) fetches, decrypts with WebCrypto and parses with GLTFLoader. `proxy.ts` 404s `/_m/` requests that aren't the page's own same-origin fetches.
- This is deterrence: the key ships in the client bundle by necessity.

### Security
- Security headers (CSP, HSTS, frame-ancestors, Permissions-Policy, etc.) are set in `next.config.mjs`. Adding a third-party script, font, iframe or API call means adding its origin to the CSP there.
- `/api/contact` checks Origin, content type and body size, rate-limits per IP and globally, and never echoes the visitor's message to their (unverified) address.

### Type Safety
- Strict TypeScript configuration enabled
- Target ES6 with ESNext module system
- All files should be `.tsx` for components, `.ts` for utilities

### Git Workflow
- Main branch: `main`
- Development branch: `dev` (currently active)
- Commit style: lowercase prefixes (`feat:`, `fix:`, etc.)
