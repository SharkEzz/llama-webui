# Split the Topology Stage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Break up `Stage` (`app/src/features/topology/Stage.tsx`, cyclomatic complexity 46, 276 lines, no test runs it) into pure functions under test, two hooks and small components, without changing what the page draws or how it reacts.

**Architecture:** What `Stage` decides (the width, color and dashes of a track, the look of a peer-to-peer link, what a link's label holds, the color of a streak, the factor of a wheel event, the canvas ratio) moves into pure functions tested in Node, as the rest of `topology/` already is. The camera and its gestures move into `useStageCamera`, the streak loop into `useStreaks`; the JSX splits into `Tracks`, `LinkChips`, `PeerChips` and `ZoomButtons`. `Stage` only wires them.

**Tech Stack:** React 19 (React Compiler lint rules), Tailwind 4, SVG and canvas 2D, Vitest in Node without a DOM.

**Spec:** none: a refactor. The behaviour to keep is the current `Stage.tsx` (master `abdffd2bd`) and the design of the page, `docs/superpowers/specs/2026-11-23-topology-2d-design.md`.

## Global Constraints

- Same output: the same SVG attributes (`d`, `stroke`, `strokeWidth` with one decimal, `strokeDasharray`, `opacity`), the same classes and the same text in each label, the same streak colors, the same disabled states of the three buttons.
- No new dependency. Tests are `*.test.ts` in the `web` Vitest project (Node, no DOM): a function that reads the DOM (`resolveColor`, `getBoundingClientRect`, `WheelEvent`) stays out of what they import.
- `app/src/lib/theme.ts` reads `window` when it loads: a module under test never imports it, directly or not.
- React rules of `conventions.mdx` › React: no `react-hooks/…` directive; a value read in an effect without re-running it goes through `useEffectEvent`.
- English comments; commits in English, each one with `pnpm lint`, `pnpm check` and the `web` tests green.
- Docs: the `topology/` table of `site/content/developers/frontend.mdx` (around line 374) lists the new files. No screenshot to retake: nothing visible changes.

## Review Focus

1. **A click right after a drag** must still be dropped (`dragged` set on pointer up, cleared by the next click or a `setTimeout(…, 0)`), or a drag that ends over a block opens its details. Browser check in Task 5.
2. **The wheel** must zoom at the pointer and never scroll the page: the listener stays non-passive and reads the camera of the last render (`useEffectEvent`). Browser check in Task 5; the factor itself is tested in Task 2.
3. **Streak colors:** a peer-to-peer dot takes the tone of the card that sends it (`fwd`: `from`, `back`: `to`), a level other than `ok` its level's color, and they follow a theme switch. Tested in Task 1 (`streakTone`); the theme switch is a browser check in Task 5.
4. **The canvas** is reallocated only per quarter of scale (`canvasRatio`), never past `MAX_RATIO`. Tested in Task 2.
5. **Keyboard focus** brings a block into view only for `:focus-visible`, not for a click. Browser check in Task 5.

---

### Task 0: Baseline

- [ ] **Step 1:** On `master`, `pnpm build`, then start it apart from the everyday instance: `node app/.output/llama-webui.mjs --host 0.0.0.0 --port 7861 --data-dir <scratchpad>/topology-baseline`. Do not touch port 7860, which the everyday instance uses.
- [ ] **Step 2:** In Chrome, open `http://192.168.0.20:7861/topology` and take screenshots of the Cards view and the Board view (dark, then light), at rest and zoomed in on a GPU. Keep them in the scratchpad for Task 5. Stop the instance.

### Task 1: The look of the drawing, pure (`stageLook.ts`)

**Files:**

- Create: `app/src/features/topology/stageLook.ts`
- Create: `app/src/features/topology/stageLook.test.ts`
- Modify: `app/src/features/topology/Stage.tsx` (lines 79, 91–102, 215–224, 252–259, 309–342, 352–357 use them)
- Modify: `app/src/features/topology/streaks.ts:209` (export `Direction`)

**Interfaces:**

- Produces, all exported from `stageLook.ts`:
  - `LEVEL_COLOR: Record<Exclude<Level, 'ok'>, string>` (moved as is)
  - `trackWidth(link: TopologyLink, flow: LinkFlow | undefined): number` (moved as is)
  - `toneOfLink(link: TopologyLink, to: TopologyNode | undefined, tones: Map<string, Tone>): string` (moved as is)
  - `interface StageLink { geo: LinkGeo; link: TopologyLink; to: TopologyNode | undefined; tone: string }`
  - `stageLinks(graph: TopologyGraph, layout: ViewLayout, tones: Map<string, Tone>): StageLink[]`: the body of the `links` memo
  - `trackStroke(link: TopologyLink, flow: LinkFlow | undefined, tone: string, busy: boolean, reducedMotion: boolean): { width: string; dash: string | undefined; stroke: string }`: the attributes of a track's `<path>` (lines 310–323)
  - `peerStroke(peer: PeerGeo, flow: PeerFlow | undefined, busy: boolean, reducedMotion: boolean): { stroke: string; width: number; opacity: number }` (lines 329–339)
  - `linkChip(link: TopologyLink, to: TopologyNode, flow: LinkFlow | undefined, spec: string | undefined, busy: boolean): { spec: string | undefined; badge: LinkBadge | null } | null`: null when the link has neither a spec nor a badge (lines 354–357)
  - `streakTone(id: string, level: Level, direction: Direction, toneOf: Map<string, string>, peerById: Map<string, PeerLink>, tones: Map<string, Tone>): string`: the CSS color of a streak, before `resolveColor` (lines 255–258)
- `stageLook.ts` imports neither `@/lib/theme` nor `themeColors.ts`.

- [ ] **Step 1: Write `stageLook.ts` by moving the code**, with the signatures above. In `Stage.tsx`, replace the moved code with calls to these functions. Keep `LEVEL_TEXT`, `CHIP_BOX` and `CHIP` in `Stage.tsx`.
- [ ] **Step 2: Write `stageLook.test.ts`**, built on `MINE` from `fixtures.ts` (two GPUs on the CPU, one behind the chipset, one integrated: memory, PCIe and internal links) laid out by `layoutCards`. The tests pin today's values:
  - `trackWidth`: a memory link `9`; an internal link `2`; a PCIe link with no flow `3`; one whose `maxBps` is `pcieBps(5, 16)`: `9.5`.
  - `toneOfLink`: memory `'var(--tone-indigo)'`; a GPU with tone `'amber'`: `TONE_VAR.amber`; a GPU with no tone, or an NVMe drive: `'var(--tone-teal)'`.
  - `stageLinks`: one entry per `layout.links` whose id is in `graph.links`, in layout order; an id missing from the graph is skipped.
  - `trackStroke`: with no flow, `stroke === 'color-mix(in oklch, var(--foreground) 13%, transparent)'` and `dash === undefined`. With a flow at level `warn` that `trackLook` shows, the stroke mixes `'var(--warning)'` at `trackLook(…).share`%. Under reduced motion, a flow that `trackLook` shows and whose `activity` is null: `dash === '10 8'`. `width` is `trackWidth(…).toFixed(1)`.
  - `peerStroke`: confirmed at rest `{ stroke: 'var(--muted-foreground)', width: 1.5, opacity: 0.85 }`; not confirmed: opacity `0.5`; reduced motion with traffic that `linkShown` shows: `{ stroke: 'var(--foreground)', width: 2.5 }`.
  - `linkChip`: null with no spec and no flow; `{ spec: 'Gen4 x8', badge: null }` with a spec and no flow; the badge equals `linkBadge(link, to, flow, busy)`.
  - `streakTone`: for a peer link `{ from: 'gpu0', to: 'gpu1' }` with tones `{ gpu0: 'amber', gpu1: 'rose' }`, `fwd` gives `TONE_VAR.amber` and `back` gives `TONE_VAR.rose`; a sender with no tone falls back to `toneOf.get(id)`, then to `'var(--tone-teal)'`; level `crit` gives `'var(--destructive)'` whatever the tone.
- [ ] **Step 3:** Run `pnpm exec vitest run --project web app/src/features/topology`. Expected: PASS, the new file included.
- [ ] **Step 4:** Run `pnpm check` and `pnpm exec oxlint -c app/src/oxlint.config.ts --deny-warnings app/src/features/topology`. Expected: no error and no `effect(` line.
- [ ] **Step 5: Commit:** `refactor: The look of the topology drawing as pure functions`.

### Task 2: Wheel, drag and canvas ratio, pure (`camera.ts`)

**Files:**

- Modify: `app/src/features/topology/camera.ts` (receives `DRAG_START`, `WHEEL_RATE`, `PINCH_RATE`, `WHEEL_LINE`, `MAX_RATIO` from `Stage.tsx:69–77`)
- Modify: `app/src/features/topology/camera.test.ts`
- Modify: `app/src/features/topology/Stage.tsx` (lines 145–148, 165–166, 190)

**Interfaces:**

- Produces, exported from `camera.ts`:
  - `wheelFactor(deltaY: number, inLines: boolean, pinch: boolean): number`, equal to `Math.exp(-deltaY * (inLines ? WHEEL_LINE : 1) * (pinch ? PINCH_RATE : WHEEL_RATE))`. The caller passes `event.deltaMode === WheelEvent.DOM_DELTA_LINE` and `event.ctrlKey`.
  - `isDrag(dx: number, dy: number): boolean`, true once `Math.hypot(dx, dy) >= DRAG_START`.
  - `canvasRatio(scale: number, pixelRatio: number): number`, equal to `Math.min(MAX_RATIO, Math.ceil(scale * pixelRatio * 4) / 4)`.

- [ ] **Step 1: Write the tests in `camera.test.ts`:**
  - `wheelFactor(100, false, false)` is close to `Math.exp(-0.15)`, about 0.861: a mouse notch zooms out by about 14%. `wheelFactor(3, true, false)` is close to `Math.exp(-0.072)`. `wheelFactor(10, false, true)` is close to `Math.exp(-0.1)`. `wheelFactor(-100, false, false) > 1`.
  - `isDrag(3, 0)` is false; `isDrag(0, 4)` is true; `isDrag(3, 3)` is true.
  - `canvasRatio(1, 1)` is `1`; `canvasRatio(1.1, 1)` is `1.25`; `canvasRatio(0.3, 1)` is `0.5`; `canvasRatio(1.5, 2)` is `2` (the cap).
- [ ] **Step 2:** Run `pnpm exec vitest run app/src/features/topology/camera.test.ts`. Expected: FAIL, the three functions are not exported yet.
- [ ] **Step 3:** Add the three functions and the moved constants to `camera.ts`, and call them from `Stage.tsx`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit:** `refactor: Wheel factor, drag threshold and canvas ratio in camera.ts`.

### Task 3: The camera and its gestures (`useStageCamera.ts`)

**Files:**

- Create: `app/src/features/topology/useStageCamera.ts`
- Modify: `app/src/features/topology/Stage.tsx` (lines 117, 120, 123–213, 274–289 move out)

**Interfaces:**

- Consumes: `wheelFactor`, `isDrag` (Task 2); `fitCamera`, `resolveCamera`, `zoomAt`, `panBy`, `reveal` from `camera.ts`.
- Produces:
  ```ts
  export interface StageCamera {
    frame: RefObject<HTMLDivElement | null>;
    /** The frame's size; null until measured. */
    room: { w: number; h: number } | null;
    camera: Camera;
    fit: Camera;
    /** What someone zoomed or moved to; null: the whole drawing. */
    chosen: Camera | null;
    dragging: boolean;
    /** Zooms around the frame's center. */
    zoom: (factor: number) => void;
    reset: () => void;
    /** Spread on the frame's div. */
    frameProps: Pick<
      HTMLAttributes<HTMLDivElement>,
      'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onClickCapture' | 'onFocus'
    >;
  }
  export function useStageCamera(natural: { w: number; h: number }): StageCamera;
  ```
- The ResizeObserver, the non-passive wheel listener (with its `useEffectEvent`), the drag refs and the `setTimeout` that clears `dragged`, and the closing of `detailPopover` and `layerTooltip` all move here unchanged. `reset()` closes both popovers, then `setChosen(null)`.

- [ ] **Step 1:** Move the code into `useStageCamera`; `Stage` calls `useStageCamera(natural)` and spreads `frameProps` on the frame. Keep every comment that gives a reason (passive wheel, click after a drag, `:focus-visible`).
- [ ] **Step 2:** Run `pnpm check` and oxlint on `app/src/features/topology` (as in Task 1, Step 4). Expected: no error, and no React Compiler rule reported (`react/hooks`, `react/set-state-in-effect`, `react/immutability`).
- [ ] **Step 3: Commit:** `refactor: The topology camera and its gestures in useStageCamera`.

### Task 4: The streak loop and the parts of the drawing

**Files:**

- Create: `app/src/features/topology/useStreaks.ts`
- Modify: `app/src/features/topology/Stage.tsx`
- Modify: `site/content/developers/frontend.mdx` (the `topology/` table, around line 374)

**Interfaces:**

- Consumes: `StageLink`, `streakTone`, `trackStroke`, `peerStroke`, `linkChip` (Task 1); `canvasRatio` (Task 2); `StageCamera` (Task 3).
- Produces:
  - `useStreaks(args: { canvas: RefObject<HTMLCanvasElement | null>; layout: ViewLayout; ratio: number; states: Map<string, LaneState>; links: StageLink[]; peerById: Map<string, PeerLink>; tones: Map<string, Tone> }): void`. It holds the four effects of lines 236–260 with their dependency lists unchanged. The `setStates` effect still depends on `theme` (read with `useTheme` inside the hook), and calls `resolveColor(streakTone(…), theme)`.
  - In `Stage.tsx`, not exported:
    - `Tracks({ links, peers, flows, peerFlows, busy, reducedMotion, width, height })`: the `<svg>`.
    - `LinkChips({ links, flows, specs, busy })`.
    - `PeerChips({ graph, peers, peerById, peerFlows, busy })`.
    - `ZoomButtons({ camera: StageCamera })`.
  - `Stage` keeps its props (`StageProps` unchanged): `BoardView` and `CardsView` do not change.

- [ ] **Step 1:** Write `useStreaks` and the four components, then reduce `Stage` to: `useStageCamera`, the `links` / `peerById` / `states` memos, `canvasRatio`, `useStreaks`, then the frame, `{backdrop}`, `<Tracks>`, `{children}`, the canvas, `<LinkChips>`, `<PeerChips>` and `<ZoomButtons>`, in today's order. Keep the canvas comment ("Above the blocks…").
- [ ] **Step 2:** In `frontend.mdx`, give the `Stage.tsx` row its new scope (it wires the parts) and add rows for `stageLook.ts`, `useStageCamera.ts` and `useStreaks.ts`. Then run `pnpm exec oxfmt site/content/developers/frontend.mdx`.
- [ ] **Step 3:** Run `pnpm lint`, `pnpm check` and `pnpm test`. Expected: all green; `pnpm lint` fails only on the files Repowise leaves untracked (`.repowise/`, `.github/copilot-instructions.md`), if they are still there.
- [ ] **Step 4:** Run `repowise update`, then `repowise next --format json`. Expected: "Break up Stage" is gone, and no new Fix-first item names a file of `topology/`.
- [ ] **Step 5: Commit:** `refactor: Split the topology Stage into its parts`.

### Task 5: Same page, checked in the browser

- [ ] **Step 1:** Build the branch and start it as in Task 0 (port 7861, a new data directory). In Chrome, open `http://192.168.0.20:7861/topology`.
- [ ] **Step 2:** Compare the screenshots with Task 0, view by view and theme by theme: tracks, labels, peer-to-peer tags and streaks are the same.
- [ ] **Step 3:** Check each gesture:
  - the wheel zooms at the pointer and the page does not scroll;
  - a touchpad pinch zooms faster than the wheel;
  - a drag pans, and releasing it over a block opens no details;
  - a plain click on a block opens its details;
  - Zoom in is disabled at the largest zoom, Zoom out at the whole drawing, Reset after a reset;
  - Tab onto a block outside the view brings it in, and a click does not move the view;
  - a light/dark switch recolors the streaks;
  - with reduced motion (Chrome DevTools › Rendering), the dashed tracks show and there are no streaks.
- [ ] **Step 4:** Stop the instance and delete its data directory. Open the PR (`refactor: Split the topology Stage`), with the plan's commit first (`docs: Add the plan for splitting the topology Stage`).
- [ ] **Optional:** `pnpm profiling pages --name stage-before` on `master` and `--name stage-after --compare stage-before` on the branch. It needs port 7860 free, so stopping the everyday instance: ask first.
