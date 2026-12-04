/**
 * This oracle owns `WaitSession`'s wait-mode practice contract in `src/practice/session.ts`
 * (including `masked`), checked after each action and at pass completion and drain.
 *
 * ```ts
 * const s = new WaitSession(lesson, stage, onPass, opts)
 * s.input({ id, midi, tMs, source }) // → one onJudge verdict per strike by pass end or drain
 * s.input(wrongBeforeFirstHit)       // → verdict 'grace', wrongCount stays 0, clean remains true
 * s.input(earlyNextStepNote)         // → 'carried' if step advances within carryMs, else 'wrong' after wrongDelayMs
 * s.release({ midi, tMs, source })   // → ends active hold; increments short iff tMs < holding.until
 * s.loopRange(fromBeat, toBeat)      // → practices only steps with fromBeat <= start < toBeat; again() repeats it
 * // on completion: onPass({ clean: wrong === 0, percent, missedBars, from })
 * ```
 *
 * Why does a key pressed after `restart()` still match step 0 when the caller uses zero-based
 * timestamps, while a delayed early note expires against an earlier step? Because `stepStartedAt`
 * tracks wall-clock `performance.now()` for UI key-help timing, only step transitions after the
 * starting step compare against `stepStartedAt`, and each buffered strike keeps the step active
 * when it arrived.
 *
 * Five moving parts determine every result: the active slice (`fromIndex` to `toIndex`), the step
 * cursor (current step, struck pitches, and pass start), the pending buffer of unjudged strikes,
 * the active long-note hold, and the pass tallies (`wrongCount`, `shortCount`, `unverified`,
 * `missedSteps`, `hintedSteps`, and `sourceHits`).
 *
 * Every strike sent to `input` receives at most one verdict on `onJudge` while open and exactly one
 * by pass completion, reset, or `drain` (source comments and `session.test.ts`). Steps advance when
 * every expected pitch is struck within `carryMs` of the previous step transition; wrong strikes
 * before the first hit are forgiven as `'grace'`, buffered next-step or delayed stray strikes expire
 * after `wrongDelayMs` blaming the step where they were struck (except microphone overtones or
 * `repeatOk` re-strikes), and non-upcoming keys cannot abort an active hold silently. Completed
 * steps with at least two quarter-note equivalents of note duration and gap enter a hold up to
 * 1,500 ms for `noteOff` sources (tracked by `holdProgress` and `'short'`/`'wrong'`/`'hit'`
 * feedback); `PassResult` reports `clean === (wrong === 0)`, floored first-try step `percent`,
 * sorted unique `missedBars`, `unverified`, `short`, `hinted`, and `from` when partial.
 * `seek(beat)` clamps past-end beats to the last step without clearing `partial`,
 * `loopRange(fromBeat, toBeat)` selects only `[fromBeat, toBeat)`, `again()` repeats that slice,
 * `restart()` resets to the full stage, and no valid sequence throws.
 *
 * The model simulates the plan directly across those five parts from pure lesson data without
 * calling `WaitSession`. Constructed histories enter grace, carry, delayed wrong after advance,
 * delayed buffered `repeatOk` and microphone overtones, wrong during final hold, exact hold and
 * carry boundaries, early and full hold releases, microphone masking, rest-bar loops, `again` after
 * `seek` and `loopRange`, default options and `drain()`, and past-end seeks.
 *
 * Limits: microphone overtone forgiveness across loop boundaries, loop-end hold gap truncation,
 * releasing a chord key before chord completion, and negative `durationMs` on out-of-order
 * mixed-source timestamps remain open.
 */

import fc from 'fast-check'
import { oracleProperty, differs, pass, violation, type Observation } from '@tanstack/oracles'
import { WaitSession, masked, type Judgement, type PassResult, type Verdict, type WaitOptions } from './session'
import type { Lesson, ScoreNote, Stage } from '../music/lessons'
import type { SourceKind } from '../input/events'

// ── Inline domain fixtures (pure data, independent of production runtime) ────

const TEST_LESSONS: readonly { lesson: Lesson; stage: Stage }[] = [
  {
    // 0: Single-hand short quarter notes (no holds, 2 bars)
    stage: 'L',
    lesson: {
      id: 'oracle-short',
      title: { de: 'Kurz', en: 'Short' },
      goal: { de: '', en: '' },
      bpm: 60,
      beatsPerBar: 4,
      notes: [
        { midi: 48, start: 0, dur: 1, hand: 'L' }, // C3 bar 1
        { midi: 50, start: 1, dur: 1, hand: 'L' }, // D3 bar 1
        { midi: 52, start: 2, dur: 1, hand: 'L' }, // E3 bar 1
        { midi: 53, start: 3, dur: 1, hand: 'L' }, // F3 bar 1
        { midi: 55, start: 4, dur: 1, hand: 'L' }, // G3 bar 2
      ],
    },
  },
  {
    // 1: Half and whole notes (triggers holdFor, repeated G3 at steps 1 and 2)
    stage: 'L',
    lesson: {
      id: 'oracle-holds',
      title: { de: 'Halten', en: 'Holds' },
      goal: { de: '', en: '' },
      bpm: 84,
      beatsPerBar: 4,
      notes: [
        { midi: 48, start: 0, dur: 2, hand: 'L' }, // C3 bar 1 (half)
        { midi: 55, start: 2, dur: 2, hand: 'L' }, // G3 bar 1 (half)
        { midi: 55, start: 4, dur: 2, hand: 'L' }, // G3 bar 2 (half, same pitch as prev)
        { midi: 48, start: 6, dur: 4, hand: 'L' }, // C3 bar 2 (whole)
      ],
    },
  },
  {
    // 2: Chords & octave/twelfth pairs (shared C4 across steps 0..1; G4 overtone of C3 in step 1)
    stage: 'LR',
    lesson: {
      id: 'oracle-chords',
      title: { de: 'Akkorde', en: 'Chords' },
      goal: { de: '', en: '' },
      bpm: 60,
      beatsPerBar: 4,
      notes: [
        { midi: 48, start: 0, dur: 1, hand: 'L' }, // C3+C4 bar 1
        { midi: 60, start: 0, dur: 1, hand: 'R' },
        { midi: 50, start: 1, dur: 1, hand: 'L' }, // D3+C4+G4 bar 1
        { midi: 60, start: 1, dur: 1, hand: 'R' },
        { midi: 67, start: 1, dur: 1, hand: 'R' },
        { midi: 60, start: 4, dur: 4, hand: 'R' }, // C4+E4+A4 bar 2 (whole chord = 1500 ms hold)
        { midi: 64, start: 4, dur: 4, hand: 'R' },
        { midi: 69, start: 4, dur: 4, hand: 'R' },
      ],
    },
  },
  {
    // 3: Rest-only leading bar [0, 4) and trailing rest bar [8, 12)
    stage: 'R',
    lesson: {
      id: 'oracle-rests',
      title: { de: 'Pausen', en: 'Rests' },
      goal: { de: '', en: '' },
      bpm: 72,
      beatsPerBar: 4,
      notes: [
        { midi: 60, start: 4, dur: 1, hand: 'R' }, // C4 bar 2
        { midi: 62, start: 5, dur: 1, hand: 'R' }, // D4 bar 2
        { midi: 64, start: 6, dur: 2, hand: 'R' }, // E4 bar 2 (half)
      ],
    },
  },
  {
    // 4: Eighth-note beatUnit: 8 with pickup bar 0
    stage: 'R',
    lesson: {
      id: 'oracle-eighths',
      title: { de: 'Achtel', en: 'Eighths' },
      goal: { de: '', en: '' },
      bpm: 92,
      beatsPerBar: 9,
      beatUnit: 8,
      pickup: 2,
      notes: [
        { midi: 65, start: 2, dur: 4, hand: 'R' }, // F4 bar 0 (2 quarters -> hold)
        { midi: 61, start: 6, dur: 1, hand: 'R' }, // Cis4 bar 0
        { midi: 63, start: 7, dur: 2, hand: 'R' }, // Dis4 bar 0 (gap=2 -> 1 quarter, no hold)
        { midi: 60, start: 9, dur: 6, hand: 'R' }, // C4 bar 1 (3 quarters -> hold)
      ],
    },
  },
  {
    // 5: Empty stage (notes only on L, run on R)
    stage: 'R',
    lesson: {
      id: 'oracle-empty',
      title: { de: 'Leer', en: 'Empty' },
      goal: { de: '', en: '' },
      bpm: 72,
      beatsPerBar: 4,
      notes: [{ midi: 48, start: 0, dur: 1, hand: 'L' }],
    },
  },
]

const PINNED_PERF_NOW = 10_000

// ── History grammar and resolver ─────────────────────────────────────────────

type RawAction =
  | { kind: 'input'; midi: number; dt: number; source: SourceKind }
  | { kind: 'release'; midi: number; dt: number; source: SourceKind }
  | { kind: 'tick'; dt: number }
  | { kind: 'markHinted' }
  | { kind: 'seek'; beat: number }
  | { kind: 'loopRange'; fromBeat: number; toBeat: number }
  | { kind: 'again' }
  | { kind: 'restart' }
  | { kind: 'drain'; dt: number; useDefaultNow: boolean }

interface WaitHistory {
  lessonIdx: number
  useDefaultOpts: boolean
  carryMs: number
  wrongDelayMs: number
  strayDelay: boolean
  repeatOk: boolean
  startTime: number
  startWithRestart: boolean
  actions: RawAction[]
}

type PlanAction =
  | { kind: 'input'; id: number; midi: number; tMs: number; source: SourceKind }
  | { kind: 'release'; midi: number; tMs: number; source: SourceKind }
  | { kind: 'tick'; tMs: number }
  | { kind: 'markHinted' }
  | { kind: 'seek'; beat: number }
  | { kind: 'loopRange'; fromBeat: number; toBeat: number }
  | { kind: 'again' }
  | { kind: 'restart' }
  | { kind: 'drain'; tMs: number; useDefaultNow: boolean }

interface WaitPlan {
  lessonIdx: number
  useDefaultOpts: boolean
  opts: Required<WaitOptions>
  startTime: number
  startWithRestart: boolean
  actions: PlanAction[]
  finalDrainMs: number
}

const PITCH_POOL = fc.oneof(
  fc.constantFrom(48, 50, 52, 53, 55, 60, 61, 62, 63, 64, 65, 67, 69, 72, 76),
  fc.integer({ min: 36, max: 84 }),
)
const SOURCE_POOL = fc.constantFrom<SourceKind>('midi', 'mic', 'touch', 'keys')
const BEAT_POOL = fc.constantFrom(0, 0.5, 1, 1.5, 2, 2 + 1e-6, 3, 4, 4 + 1e-6, 5, 6, 7, 8, 9, 12, 16)

const actionArb: fc.Arbitrary<RawAction> = fc.oneof(
  {
    weight: 45,
    arbitrary: fc.record({
      kind: fc.constant('input' as const),
      midi: PITCH_POOL,
      dt: fc.integer({ min: 0, max: 2000 }),
      source: SOURCE_POOL,
    }),
  },
  {
    weight: 15,
    arbitrary: fc.record({
      kind: fc.constant('release' as const),
      midi: PITCH_POOL,
      dt: fc.integer({ min: 0, max: 1600 }),
      source: SOURCE_POOL,
    }),
  },
  {
    weight: 20,
    arbitrary: fc.record({
      kind: fc.constant('tick' as const),
      dt: fc.integer({ min: 0, max: 1600 }),
    }),
  },
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('markHinted' as const) }) },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('seek' as const),
      beat: BEAT_POOL,
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('loopRange' as const),
      fromBeat: BEAT_POOL,
      toBeat: BEAT_POOL,
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('again' as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('restart' as const) }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('drain' as const),
      dt: fc.integer({ min: 0, max: 200 }),
      useDefaultNow: fc.boolean(),
    }),
  },
)

// Pure primitive/record grammar without .chain or unmappable .map so every fixed/constructed
// history shrinks cleanly (ORC-004).
const waitHistoryArb: fc.Arbitrary<WaitHistory> = fc.record({
  lessonIdx: fc.integer({ min: 0, max: TEST_LESSONS.length - 1 }),
  useDefaultOpts: fc.boolean(),
  carryMs: fc.constantFrom(100, 300, 450),
  wrongDelayMs: fc.constantFrom(200, 350, 500),
  strayDelay: fc.boolean(),
  repeatOk: fc.boolean(),
  startTime: fc.integer({ min: 0, max: 500 }),
  startWithRestart: fc.boolean(),
  actions: fc.array(actionArb, { minLength: 1, maxLength: 28 }),
})

function resolveHistory(h: WaitHistory): WaitPlan {
  let t = h.startTime
  let nextId = 1
  const actions: PlanAction[] = []
  for (const a of h.actions) {
    if (a.kind === 'input') {
      t += a.dt
      actions.push({ kind: 'input', id: nextId++, midi: a.midi, tMs: t, source: a.source })
    } else if (a.kind === 'release') {
      t += a.dt
      actions.push({ kind: 'release', midi: a.midi, tMs: t, source: a.source })
    } else if (a.kind === 'tick') {
      t += a.dt
      actions.push({ kind: 'tick', tMs: t })
    } else if (a.kind === 'drain') {
      t += a.dt
      actions.push({ kind: 'drain', tMs: t, useDefaultNow: a.useDefaultNow })
    } else {
      actions.push(a)
    }
  }
  return {
    lessonIdx: h.lessonIdx,
    useDefaultOpts: h.useDefaultOpts,
    opts: h.useDefaultOpts
      ? { carryMs: 450, wrongDelayMs: 350, strayDelay: false, repeatOk: false }
      : { carryMs: h.carryMs, wrongDelayMs: h.wrongDelayMs, strayDelay: h.strayDelay, repeatOk: h.repeatOk },
    startTime: h.startTime,
    startWithRestart: h.startWithRestart,
    actions,
    finalDrainMs: t + 100,
  }
}

// ── Independent pure model (no production imports) ───────────────────────────

const MODEL_OVERTONE_STEPS = [12, 19, 24, 28, 31, 34, 36, 38, 40]
const MODEL_MASKED_STEPS = [12, 19, 24]
const MODEL_HOLD_SHARE = 0.8
const MODEL_HOLD_MIN_QUARTERS = 2
const MODEL_HOLD_MAX_MS = 1500
const MODEL_CAPS: Record<SourceKind, { noteOff: boolean; overtones: boolean }> = {
  midi: { noteOff: true, overtones: false },
  touch: { noteOff: true, overtones: false },
  keys: { noteOff: true, overtones: false },
  mic: { noteOff: false, overtones: true },
}

interface ModelStep {
  start: number
  notes: ScoreNote[]
}

interface RecordedJudgement {
  id?: number
  midi: number
  source: SourceKind
  verdict: Verdict
  step: number
  atMs: number
}

interface FeedbackItem {
  midi: number
  kind: 'hit' | 'wrong' | 'short'
  tMs: number
}

interface StepSnapshot {
  index: number
  fromIndex: number
  toIndex: number
  fromBeat: number
  toBeat: number | null
  partial: boolean
  finished: boolean
  started: boolean
  wrongCount: number
  shortCount: number
  graceMisses: number
  unverified: number
  stepMissed: boolean
  expected: number[]
  beat: number
  holding: { midis: number[]; beats: number; durMs: number } | null
  holdProgress: number | null
  feedback: FeedbackItem[]
  judgements: RecordedJudgement[]
  passes: PassResult[]
}

interface TraceOutcome {
  steps: StepSnapshot[]
  finalDrained: RecordedJudgement[]
  threw: boolean
}

function modelStepsFor(lesson: Lesson, stage: Stage): ModelStep[] {
  const stageNotes = stage === 'LR' ? lesson.notes : lesson.notes.filter((n) => n.hand === stage)
  const out: ModelStep[] = []
  for (const n of stageNotes) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.start - n.start) < 1e-6) last.notes.push(n)
    else out.push({ start: n.start, notes: [n] })
  }
  return out
}

function modelBarOf(lesson: Pick<Lesson, 'beatsPerBar' | 'pickup'>, beat: number): number {
  const i = Math.floor(beat / lesson.beatsPerBar + 1e-6)
  return lesson.pickup ? i : i + 1
}

function modelMasked(notes: ReadonlySet<number>, m: number): boolean {
  return MODEL_MASKED_STEPS.some((d) => notes.has(m - d))
}

/**
 * Pure reference simulation of `WaitSession` built from the five state pieces in the laws:
 * active slice, step cursor, pending buffer (preserving strike-time `step`), active hold, and pass
 * tallies.
 */
function simulatePlan(plan: WaitPlan): TraceOutcome {
  const { lesson, stage } = TEST_LESSONS[plan.lessonIdx]
  const steps = modelStepsFor(lesson, stage)
  const opts = plan.opts

  // Active slice & cursor
  let fromIndex = 0
  let toIndex = steps.length
  let fromBeat = 0
  let toBeat: number | null = null
  let index = 0
  let started = false
  let passStart = 0
  let stepStartedAt = 0
  let struck = new Set<number>()
  let struckBy = new Map<number, SourceKind>()
  let lastStruck = new Set<number>()

  // Pending buffer (each strike keeps the step active when it arrived)
  let recent: { id: number; midi: number; tMs: number; source: SourceKind; used: boolean; repeat: boolean; step: number }[] = []

  // Active hold
  const holdRef: { current: { midis: Set<number>; start: number; until: number; beats: number } | null } = { current: null }

  // Pass tallies & feedback
  let wrongCount = 0
  let shortCount = 0
  let graceMisses = 0
  let unverified = 0
  let missedSteps = new Set<number>()
  let hintedSteps = new Set<number>()
  let sourceHits: Record<string, number> = {}
  let feedback: FeedbackItem[] = []

  let stepJudgements: RecordedJudgement[] = []
  let stepPasses: PassResult[] = []

  const isPartial = () => fromIndex > 0 || toIndex < steps.length
  const isFinished = () => index >= toIndex
  const currentStep = () => (index < toIndex ? steps[index] : undefined)
  const expectedSet = () => new Set(currentStep()?.notes.map((n) => n.midi) ?? [])
  const upcomingSet = () => new Set(index + 1 < toIndex ? steps[index + 1].notes.map((n) => n.midi) : [])

  const isOvertone = (midi: number) => {
    const near = [steps[index - 1], currentStep(), steps[index + 1]]
    return near.some((st) => st?.notes.some((n) => MODEL_OVERTONE_STEPS.includes(midi - n.midi)))
  }

  const pushJudge = (r: { id: number; midi: number; source: SourceKind }, verdict: Verdict, atMs: number, atStep = index) => {
    stepJudgements.push({ id: r.id, midi: r.midi, source: r.source, verdict, step: atStep, atMs })
  }

  const drain = (nowMs: number) => {
    for (const r of recent) {
      if (r.used) continue
      r.used = true
      pushJudge(r, 'dropped', nowMs, index)
    }
    recent = []
  }

  const resetFull = () => {
    drain(PINNED_PERF_NOW)
    holdRef.current = null
    shortCount = 0
    struckBy = new Map()
    index = 0
    fromIndex = 0
    fromBeat = 0
    toIndex = steps.length
    toBeat = null
    struck = new Set()
    lastStruck = new Set()
    wrongCount = 0
    missedSteps = new Set()
    hintedSteps = new Set()
    started = false
    graceMisses = 0
    unverified = 0
    sourceHits = {}
    recent = []
    passStart = 0
    stepStartedAt = PINNED_PERF_NOW
  }

  const holdFor = (step: ModelStep, nowMs: number) => {
    const unit = lesson.beatUnit ?? 4
    const next = index + 1 < toIndex ? steps[index + 1] : undefined
    const gap = next ? next.start - step.start : Infinity
    if ((gap * 4) / unit < MODEL_HOLD_MIN_QUARTERS) return null
    const long = step.notes.filter((n) => {
      const src = struckBy.get(n.midi)
      return (n.dur * 4) / unit >= MODEL_HOLD_MIN_QUARTERS && src !== undefined && MODEL_CAPS[src].noteOff
    })
    if (!long.length) return null
    const beats = Math.min(Math.max(...long.map((n) => n.dur)), gap)
    const ms = Math.min(MODEL_HOLD_MAX_MS, ((beats * 60) / lesson.bpm) * 1000 * MODEL_HOLD_SHARE)
    return { midis: new Set(long.map((n) => n.midi)), start: nowMs, until: nowMs + ms, beats }
  }

  const advance = (nowMs: number) => {
    index++
    lastStruck = struck
    struck = new Set()
    struckBy = new Map()
    stepStartedAt = nowMs
    if (index < toIndex) return false
    drain(nowMs)
    const total = toIndex - fromIndex
    const pct = total <= 0 ? 100 : Math.floor((100 * Math.max(0, total - missedSteps.size)) / total)
    const toBar = toBeat !== null ? modelBarOf(lesson, steps[toIndex - 1].start) : undefined
    const topSource = Object.entries(sourceHits).sort((a, b) => b[1] - a[1])[0][0]
    const missedBars = [...new Set([...missedSteps].map((i) => modelBarOf(lesson, steps[i].start)))].sort((a, b) => a - b)
    stepPasses.push({
      clean: wrongCount === 0,
      wrong: wrongCount,
      durationMs: nowMs - passStart,
      unverified,
      short: shortCount,
      source: topSource,
      percent: pct,
      hinted: hintedSteps.size,
      missedBars,
      ...(isPartial() ? { from: { beat: fromBeat, bar: modelBarOf(lesson, fromBeat), ...(toBar !== undefined ? { toBar } : {}) } } : {}),
    })
    return true
  }

  const consume = (nowMs: number) => {
    let advanced = true
    while (advanced && currentStep()) {
      advanced = false
      const exp = expectedSet()
      for (const r of recent) {
        if (r.used || !exp.has(r.midi) || struck.has(r.midi)) continue
        if (index > fromIndex && r.tMs < stepStartedAt - opts.carryMs) continue
        r.used = true
        pushJudge(r, index > fromIndex && r.tMs < stepStartedAt ? 'carried' : 'hit', nowMs)
        if (!started) {
          started = true
          passStart = r.tMs
        }
        struckBy.set(r.midi, r.source)
        if (MODEL_CAPS[r.source].overtones && modelMasked(exp, r.midi)) unverified++
        sourceHits[r.source] = (sourceHits[r.source] ?? 0) + 1
        struck.add(r.midi)
        feedback.push({ midi: r.midi, kind: 'hit', tMs: nowMs })
      }
      if (!holdRef.current && [...exp].every((m) => struck.has(m))) {
        const h = holdFor(currentStep()!, nowMs)
        if (h) {
          holdRef.current = h
          return
        }
        if (advance(nowMs)) return
        advanced = true
      }
    }
  }

  const markWrong = (r: (typeof recent)[number], nowMs: number) => {
    r.used = true
    if (r.repeat && opts.repeatOk) {
      pushJudge(r, 'ignored', nowMs, r.step)
      return
    }
    if (MODEL_CAPS[r.source].overtones && isOvertone(r.midi)) {
      pushJudge(r, 'overtone', nowMs, r.step)
      return
    }
    if (!started || r.tMs < passStart) {
      graceMisses++
      pushJudge(r, 'grace', nowMs, r.step)
      return
    }
    pushJudge(r, 'wrong', nowMs, r.step)
    wrongCount++
    missedSteps.add(r.step)
    feedback.push({ midi: r.midi, kind: 'wrong', tMs: nowMs })
  }

  const endHold = (nowMs: number) => {
    holdRef.current = null
    advance(nowMs)
    consume(nowMs)
  }

  const applyLoop = (fb: number, tb: number) => {
    resetFull()
    const from = steps.findIndex((st) => st.start >= fb - 1e-6)
    const end = steps.findIndex((st) => st.start >= tb - 1e-6)
    const to = end < 0 ? steps.length : end
    if (from < 0 || to <= from) {
      const at = from < 0 ? steps.length : from
      fromIndex = at
      index = at
      fromBeat = fb
      toIndex = at
      toBeat = tb
      return
    }
    fromIndex = from
    index = from
    fromBeat = steps[from].start
    toIndex = to
    toBeat = tb
  }

  const applySeek = (beat: number) => {
    resetFull()
    if (steps.length > 0) {
      const found = steps.findIndex((st) => st.start >= beat - 1e-6)
      const i = found < 0 ? steps.length - 1 : found
      if (i > 0) {
        index = i
        fromIndex = i
        fromBeat = steps[i].start
      }
    }
  }

  if (plan.startWithRestart) resetFull()

  const snapshots: StepSnapshot[] = []
  let lastTMs = plan.startTime

  for (const a of plan.actions) {
    stepJudgements = []
    stepPasses = []

    if (a.kind === 'input') {
      lastTMs = a.tMs
      if (holdRef.current && upcomingSet().has(a.midi)) endHold(a.tMs)
      if (isFinished()) {
        pushJudge({ id: a.id, midi: a.midi, source: a.source }, 'ignored', a.tMs, index)
      } else {
        const again = struck.has(a.midi) || (lastStruck.has(a.midi) && a.tMs - stepStartedAt < opts.carryMs)
        for (const r of recent) {
          if (!r.used && a.tMs - r.tMs >= 2000) {
            r.used = true
            pushJudge(r, 'dropped', a.tMs, index)
          }
        }
        recent = recent.filter((r) => a.tMs - r.tMs < 2000)
        recent.push({ id: a.id, midi: a.midi, tMs: a.tMs, source: a.source, used: false, repeat: again, step: index })
        consume(a.tMs)
        const r = recent[recent.length - 1]
        if (r && !r.used && opts.repeatOk && again && !upcomingSet().has(r.midi)) {
          r.used = true
          pushJudge(r, 'ignored', a.tMs, index)
        } else if (r && !r.used && !upcomingSet().has(r.midi)) {
          if (MODEL_CAPS[a.source].overtones && isOvertone(r.midi)) {
            r.used = true
            pushJudge(r, 'overtone', a.tMs, index)
          } else if (!opts.strayDelay) {
            markWrong(r, a.tMs)
          }
        }
      }
    } else if (a.kind === 'release') {
      lastTMs = a.tMs
      const h = holdRef.current
      if (h && h.midis.has(a.midi)) {
        if (a.tMs < h.until) {
          shortCount++
          feedback.push({ midi: a.midi, kind: 'short', tMs: a.tMs })
        }
        endHold(a.tMs)
      }
    } else if (a.kind === 'tick') {
      lastTMs = a.tMs
      if (holdRef.current && a.tMs >= holdRef.current.until) endHold(a.tMs)
      for (const r of recent) {
        if (!r.used && a.tMs - r.tMs >= opts.wrongDelayMs) markWrong(r, a.tMs)
      }
      feedback = feedback.filter((f) => a.tMs - f.tMs < 900)
    } else if (a.kind === 'markHinted') {
      if (!isFinished()) hintedSteps.add(index)
    } else if (a.kind === 'seek') {
      applySeek(a.beat)
    } else if (a.kind === 'loopRange') {
      applyLoop(a.fromBeat, a.toBeat)
    } else if (a.kind === 'again') {
      const fb: number = fromBeat
      const tb: number | null = toBeat
      const wasPartial = isPartial()
      if (tb !== null) applyLoop(fb, tb)
      else if (wasPartial) applySeek(fb)
      else resetFull()
    } else if (a.kind === 'restart') {
      resetFull()
    } else if (a.kind === 'drain') {
      if (!a.useDefaultNow) lastTMs = a.tMs
      drain(a.useDefaultNow ? PINNED_PERF_NOW : a.tMs)
    }

    const h = holdRef.current
    snapshots.push({
      index,
      fromIndex,
      toIndex,
      fromBeat,
      toBeat,
      partial: isPartial(),
      finished: isFinished(),
      started,
      wrongCount,
      shortCount,
      graceMisses,
      unverified,
      stepMissed: missedSteps.has(index),
      expected: [...expectedSet()],
      beat: currentStep()?.start ?? 0,
      holding: h ? { midis: [...h.midis], beats: h.beats, durMs: h.until - h.start } : null,
      holdProgress: h ? Math.min(1, Math.max(0, (lastTMs - h.start) / Math.max(1, h.until - h.start))) : null,
      feedback: feedback.map((f) => ({ ...f })),
      judgements: stepJudgements,
      passes: stepPasses,
    })
  }

  stepJudgements = []
  drain(plan.finalDrainMs)

  return { steps: snapshots, finalDrained: stepJudgements, threw: false }
}

// ── Shared driver and reach tracker ──────────────────────────────────────────

const ALL_STATES = [
  'grace',
  'carried',
  'delayed-wrong-after-advance',
  'delayed-repeat-ignored',
  'delayed-mic-overtone',
  'wrong-during-final-hold',
  'hold-short-release',
  'hold-completed',
  'hold-interrupted-next',
  'mic-overtone',
  'mic-unverified',
  'repeat-ignored',
  'stray-delayed',
  'clean-pass',
  'imperfect-pass',
  'partial-pass',
  'loop-completed-pass',
  'seek-middle',
  'seek-past-end',
  'loop-non-empty',
  'loop-empty',
  'again-after-seek',
  'again-repeat',
  'restart-used',
  'default-opts-used',
  'default-drain-used',
  'empty-stage',
  'completed-pass',
] as const

function snapshotOf(s: WaitSession, lastTMs: number, judgements: RecordedJudgement[], passes: PassResult[]): StepSnapshot {
  return {
    index: s.index,
    fromIndex: s.fromIndex,
    toIndex: s.toIndex,
    fromBeat: s.fromBeat,
    toBeat: s.toBeat,
    partial: s.partial,
    finished: s.finished,
    started: s.started,
    wrongCount: s.wrongCount,
    shortCount: s.shortCount,
    graceMisses: s.graceMisses,
    unverified: s.unverified,
    stepMissed: s.stepMissed,
    expected: [...s.expected],
    beat: s.beat,
    holding: s.holding ? { midis: [...s.holding.midis], beats: s.holding.beats, durMs: s.holding.until - s.holding.start } : null,
    holdProgress: s.holdProgress(lastTMs),
    feedback: s.feedback.map((f) => ({ midi: f.midi, kind: f.kind, tMs: f.tMs })),
    judgements,
    passes,
  }
}

function runSessionDriver(plan: WaitPlan, observe: (checkpoint: string, value: unknown) => void) {
  const { lesson, stage } = TEST_LESSONS[plan.lessonIdx]
  // Pin performance.now deterministically only around WaitSession execution (restored before
  // returning so shrinking budgets stay on real wall-clock time).
  const origNow = performance.now
  performance.now = () => PINNED_PERF_NOW
  try {
    let stepJudgements: RecordedJudgement[] = []
    let stepPasses: PassResult[] = []
    const onPass = (r: PassResult) => stepPasses.push({ ...r, missedBars: [...r.missedBars] })
    const s = plan.useDefaultOpts ? new WaitSession(lesson, stage, onPass) : new WaitSession(lesson, stage, onPass, plan.opts)
    s.onJudge = (j: Judgement) => {
      stepJudgements.push({
        ...(j.id !== undefined ? { id: j.id } : {}),
        midi: j.midi,
        source: j.source,
        verdict: j.verdict,
        step: j.step,
        atMs: j.atMs,
      })
    }
    if (plan.startWithRestart) s.restart()

    let lastTMs = plan.startTime
    for (let i = 0; i < plan.actions.length; i++) {
      const a = plan.actions[i]
      stepJudgements = []
      stepPasses = []
      if (a.kind === 'input') {
        lastTMs = a.tMs
        s.input({ id: a.id, midi: a.midi, tMs: a.tMs, source: a.source })
      } else if (a.kind === 'release') {
        lastTMs = a.tMs
        s.release({ midi: a.midi, tMs: a.tMs, source: a.source })
      } else if (a.kind === 'tick') {
        lastTMs = a.tMs
        s.tick(a.tMs)
      } else if (a.kind === 'markHinted') {
        s.markHinted()
      } else if (a.kind === 'seek') {
        s.seek(a.beat)
      } else if (a.kind === 'loopRange') {
        s.loopRange(a.fromBeat, a.toBeat)
      } else if (a.kind === 'again') {
        s.again()
      } else if (a.kind === 'restart') {
        s.restart()
      } else if (a.kind === 'drain') {
        if (a.useDefaultNow) s.drain()
        else {
          lastTMs = a.tMs
          s.drain(a.tMs)
        }
      }
      observe(`step:${i}`, snapshotOf(s, lastTMs, stepJudgements, stepPasses))
    }

    stepJudgements = []
    s.drain(plan.finalDrainMs)
    observe('final', { drained: stepJudgements })
  } catch (err) {
    observe('error', err instanceof Error ? err : new Error(String(err)))
  } finally {
    performance.now = origNow
  }
}

function collectStates(plan: WaitPlan, _trace: ReadonlyArray<Observation>, expected: TraceOutcome): Iterable<string> {
  const reached = new Set<string>()
  const { lesson, stage } = TEST_LESSONS[plan.lessonIdx]
  const totalSteps = modelStepsFor(lesson, stage).length
  if (totalSteps === 0) reached.add('empty-stage')
  if (plan.useDefaultOpts) reached.add('default-opts-used')

  let prevPartial = false
  let prevToBeat: number | null = null
  for (let i = 0; i < plan.actions.length && i < expected.steps.length; i++) {
    const a = plan.actions[i]
    const prevIdx = i === 0 ? 0 : expected.steps[i - 1].index
    const snap = expected.steps[i]

    for (const j of snap.judgements) {
      if (j.verdict === 'grace') reached.add('grace')
      if (j.verdict === 'carried') reached.add('carried')
      if (j.verdict === 'overtone') {
        reached.add('mic-overtone')
        if (a.kind === 'tick') reached.add('delayed-mic-overtone')
      }
      if (j.verdict === 'ignored' && plan.opts.repeatOk) {
        reached.add('repeat-ignored')
        if (a.kind === 'tick') reached.add('delayed-repeat-ignored')
      }
      if (j.verdict === 'wrong' && j.step !== snap.index) {
        reached.add('delayed-wrong-after-advance')
      }
    }
    if (a.kind === 'input' && expected.steps[i - 1]?.holding && snap.judgements.some((j) => j.verdict === 'wrong') && snap.toIndex > 0 && snap.index === snap.toIndex - 1) {
      reached.add('wrong-during-final-hold')
    }
    if (a.kind === 'input' && expected.steps[i - 1]?.holding && snap.index > prevIdx) {
      reached.add('hold-interrupted-next')
    }
    if (a.kind === 'release' && expected.steps[i - 1]?.holding && !snap.holding && snap.shortCount > (expected.steps[i - 1]?.shortCount ?? 0)) {
      reached.add('hold-short-release')
    }
    if (a.kind === 'tick' && expected.steps[i - 1]?.holding && !snap.holding && snap.index > prevIdx) {
      reached.add('hold-completed')
    }
    if (a.kind === 'seek') {
      const lastStart = totalSteps > 0 ? modelStepsFor(lesson, stage)[totalSteps - 1].start : 0
      if (totalSteps > 0 && a.beat > lastStart + 1e-6) reached.add('seek-past-end')
      else if (snap.fromIndex > 0) reached.add('seek-middle')
    }
    if (a.kind === 'loopRange') {
      if (snap.toIndex > snap.fromIndex) reached.add('loop-non-empty')
      else reached.add('loop-empty')
    }
    if (a.kind === 'again') {
      reached.add('again-repeat')
      if (prevToBeat === null && prevPartial) reached.add('again-after-seek')
    }
    if (a.kind === 'restart') reached.add('restart-used')
    if (a.kind === 'drain' && a.useDefaultNow) reached.add('default-drain-used')
    if (plan.opts.strayDelay && snap.judgements.some((j) => j.verdict === 'wrong')) reached.add('stray-delayed')
    if (snap.unverified > 0) reached.add('mic-unverified')

    for (const p of snap.passes) {
      reached.add('completed-pass')
      if (p.clean) reached.add('clean-pass')
      else reached.add('imperfect-pass')
      if (p.from !== undefined) {
        reached.add('partial-pass')
        if (p.from.toBar !== undefined) reached.add('loop-completed-pass')
      }
    }
    prevPartial = snap.partial
    prevToBeat = snap.toBeat
  }
  return reached
}

function traceStepsFrom(observations: ReadonlyArray<Observation>): {
  errorObs: Observation | undefined
  stepObs: Map<number, StepSnapshot>
  finalObs: { drained: RecordedJudgement[] } | undefined
} {
  let errorObs: Observation | undefined
  const stepObs = new Map<number, StepSnapshot>()
  let finalObs: { drained: RecordedJudgement[] } | undefined
  for (const obs of observations) {
    if (obs.checkpoint === 'error') errorObs = obs
    else if (obs.checkpoint === 'final') finalObs = obs.value as { drained: RecordedJudgement[] }
    else if (obs.checkpoint.startsWith('step:')) {
      stepObs.set(Number(obs.checkpoint.slice(5)), obs.value as StepSnapshot)
    }
  }
  return { errorObs, stepObs, finalObs }
}

const RUNS = 60
const FIXED_SEEDS = [42] as const
const BASES = 3

// ── Law 1: Verdict conservation ──────────────────────────────────────────────

oracleProperty({
  id: 'wait-verdict-conservation',
  owns: ['src/practice/session.ts'],
  law: {
    statement:
      'For every valid lesson, stage, options, and sequence of WaitSession actions, every NoteOn passed to input receives at most one onJudge verdict while open and exactly one once the pass finishes, resets, or drains.',
    authority: 'Source comments at packages/core/src/practice/session.ts#L39 and #L116; packages/core/src/practice/session.test.ts#L349',
    limits: 'Only inputs carrying numeric ids assigned by the plan are tracked; anonymous NoteOn values are excluded.',
  },
  histories: {
    arbitrary: waitHistoryArb,
    runs: RUNS,
    fixedSeeds: [...FIXED_SEEDS],
    bases: BASES,
    states: ['completed-pass', 'restart-used', 'default-drain-used'],
    measured: ALL_STATES,
    constructed: [
      {
        name: 'full pass with buffered drains, default drain(), and restart',
        enters: ['completed-pass', 'restart-used', 'default-drain-used'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 0,
          useDefaultOpts: false,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 50, dt: 50, source: 'midi' }, // buffered upcoming D3
            { kind: 'drain', dt: 10, useDefaultNow: true }, // drains with default performance.now()
            { kind: 'input', midi: 50, dt: 50, source: 'midi' }, // buffered upcoming D3
            { kind: 'restart' }, // drains D3
            { kind: 'input', midi: 48, dt: 50, source: 'midi' },
            { kind: 'input', midi: 50, dt: 50, source: 'midi' },
            { kind: 'input', midi: 52, dt: 50, source: 'midi' },
            { kind: 'input', midi: 53, dt: 50, source: 'midi' },
            { kind: 'input', midi: 55, dt: 50, source: 'midi' },
          ],
        }),
      },
    ],
  },
  resolve: resolveHistory,
  model: simulatePlan,
  reached: collectStates,
  driver: runSessionDriver,
  check: (plan, observations, expected) => {
    const { errorObs, stepObs, finalObs } = traceStepsFrom(observations)
    if (errorObs) return violation('error', `unexpected error: ${String(errorObs.value)}`, 'verdict conservation')

    const seen = new Map<number, RecordedJudgement[]>()
    for (let i = 0; i < plan.actions.length; i++) {
      const snap = stepObs.get(i)
      if (!snap) continue
      const exp = expected.steps[i]
      for (let k = 0; k < snap.judgements.length; k++) {
        const j = snap.judgements[k]
        if (plan.actions[i].kind === 'drain' && exp.judgements[k]) {
          const atCmp = differs(`step:${i}`, 'verdict conservation', j.atMs, exp.judgements[k].atMs, 'drain atMs differs')
          if (atCmp) return atCmp
        }
        if (j.id === undefined) continue
        const list = seen.get(j.id) ?? []
        list.push(j)
        seen.set(j.id, list)
        if (list.length > 1) {
          return violation(`step:${i}`, `input id ${j.id} received multiple verdicts`, 'verdict conservation', {
            actual: list,
            expected: [list[0]],
          })
        }
      }
    }
    if (!finalObs) return pass
    for (const j of finalObs.drained) {
      if (j.id === undefined) continue
      const list = seen.get(j.id) ?? []
      list.push(j)
      seen.set(j.id, list)
      if (list.length > 1) {
        return violation('final', `input id ${j.id} received multiple verdicts`, 'verdict conservation', {
          actual: list,
          expected: [list[0]],
        })
      }
    }
    if (stepObs.size < plan.actions.length) return pass
    for (const a of plan.actions) {
      if (a.kind !== 'input') continue
      const got = seen.get(a.id) ?? []
      if (got.length !== 1) {
        return violation('final', `input id ${a.id} received ${got.length} verdicts instead of 1`, 'verdict conservation', {
          actual: got.length,
          expected: 1,
        })
      }
      if (got[0].midi !== a.midi || got[0].source !== a.source) {
        return violation('final', `verdict metadata mismatch for input ${a.id}`, 'verdict conservation', {
          actual: got[0],
          expected: { midi: a.midi, source: a.source },
        })
      }
    }
    return pass
  },
  calibrations: [
    {
      name: 'drop a verdict from default drain',
      law: 'verdict conservation',
      history: { constructed: 'full pass with buffered drains, default drain(), and restart' },
      corrupt: (trace) =>
        trace.map((obs) => {
          if (obs.checkpoint !== 'step:1') return obs
          const snap = obs.value as StepSnapshot
          return { ...obs, value: { ...snap, judgements: [] } }
        }),
    },
  ],
})

// ── Law 2: Step advancement, grace period, carry window, and wrong attribution ─

oracleProperty({
  id: 'wait-step-and-timing',
  owns: ['src/practice/session.ts'],
  law: {
    statement:
      'For every non-empty stage, WaitOptions, and sequence of strikes and ticks, steps advance when all expected pitches arrive within carryMs, wrong strikes before the first hit are grace, delayed expirations attribute their step to where they were struck, mic overtones are forgiven, and repeatOk ignores re-strikes.',
    authority:
      'README.md#L16; packages/core/src/practice/session.ts#L6-L20, #L39-L50, #L70-L76; packages/core/src/practice/session.test.ts#L23-L66, #L182-L245, #L349-L478',
    limits: 'Overtone forgiveness across loop boundaries and non-monotonic timestamps across sources remain open.',
  },
  histories: {
    arbitrary: waitHistoryArb,
    runs: RUNS,
    fixedSeeds: [...FIXED_SEEDS],
    bases: BASES,
    states: [
      'grace',
      'carried',
      'delayed-wrong-after-advance',
      'delayed-repeat-ignored',
      'delayed-mic-overtone',
      'mic-overtone',
      'repeat-ignored',
      'stray-delayed',
      'default-opts-used',
    ],
    measured: ALL_STATES,
    constructed: [
      {
        name: 'grace then restart with zero-based timestamps and carry',
        enters: ['grace', 'carried'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 0,
          useDefaultOpts: false,
          carryMs: 450,
          wrongDelayMs: 350,
          strayDelay: false,
          repeatOk: false,
          startTime: 0,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 60, dt: 50, source: 'midi' }, // grace before C3
            { kind: 'input', midi: 50, dt: 100, source: 'midi' }, // early D3 (step 1)
            { kind: 'input', midi: 48, dt: 50, source: 'midi' }, // hit C3 -> carries D3
          ],
        }),
      },
      {
        name: 'delayed wrong expires after advancing past strike step',
        enters: ['delayed-wrong-after-advance'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 0,
          useDefaultOpts: false,
          carryMs: 100,
          wrongDelayMs: 200,
          strayDelay: false,
          repeatOk: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 48, dt: 50, source: 'midi' }, // step 0 -> 1
            { kind: 'input', midi: 52, dt: 50, source: 'midi' }, // E3 buffered at step 1 (upcoming)
            { kind: 'input', midi: 50, dt: 150, source: 'midi' }, // D3 > carryMs -> advances to step 2
            { kind: 'tick', dt: 200 }, // E3 expires as wrong (struck at step 1, now at step 2)
          ],
        }),
      },
      {
        name: 'exact carry, passStart, 900ms feedback, and 2000ms drop boundaries',
        enters: ['carried'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 0,
          useDefaultOpts: false,
          carryMs: 100,
          wrongDelayMs: 200,
          strayDelay: false,
          repeatOk: true,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 48, dt: 0, source: 'midi' }, // t=100: C3 hits, passStart=100, stepStartedAt=100
            { kind: 'input', midi: 66, dt: 0, source: 'midi' }, // t=100: r.tMs === passStart (wrong, not grace)
            { kind: 'input', midi: 48, dt: 100, source: 'midi' }, // t=200: tMs - stepStartedAt === 100 === carryMs (not repeat)
            { kind: 'input', midi: 52, dt: 0, source: 'midi' }, // t=200: E3 buffered
            { kind: 'input', midi: 50, dt: 100, source: 'midi' }, // t=300: D3 -> step 2 (stepStartedAt=300), E3 tMs===300-100 carried
            { kind: 'tick', dt: 900 }, // t=1200: 1200 - 300 === 900 -> prunes t=300 feedback
            { kind: 'input', midi: 55, dt: 0, source: 'midi' }, // t=1200: G3 (step 4, upcoming at step 3) buffered
            { kind: 'input', midi: 66, dt: 2000, source: 'midi' }, // t=3200: 3200 - 1200 === 2000 -> drops G3
          ],
        }),
      },
      {
        name: 'mic overtone, strayDelay, repeatOk, and delayed buffered repeat/overtone',
        enters: ['mic-overtone', 'repeat-ignored', 'stray-delayed', 'delayed-mic-overtone', 'delayed-repeat-ignored'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 2, // step 0: C3+C4, step 1: D3+C4+G4
          useDefaultOpts: false,
          carryMs: 450,
          wrongDelayMs: 200,
          strayDelay: true,
          repeatOk: true,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 48, dt: 50, source: 'midi' }, // C3 on step 0
            { kind: 'input', midi: 48, dt: 50, source: 'midi' }, // immediate repeat C3 -> ignored
            { kind: 'input', midi: 76, dt: 50, source: 'mic' }, // immediate E5 overtone (+28) -> overtone
            { kind: 'input', midi: 42, dt: 50, source: 'midi' }, // stray -> delayed
            { kind: 'tick', dt: 200 }, // stray expires wrong
            { kind: 'restart' },
            { kind: 'input', midi: 48, dt: 50, source: 'mic' }, // C3 on step 0
            { kind: 'input', midi: 67, dt: 50, source: 'mic' }, // G4 in upcoming (step 1) & +19 overtone -> buffered
            { kind: 'tick', dt: 200 }, // delayed overtone in wrong()
            { kind: 'restart' },
            { kind: 'input', midi: 60, dt: 50, source: 'midi' }, // C4 on step 0
            { kind: 'input', midi: 60, dt: 50, source: 'midi' }, // again=true & C4 in upcoming (step 1) -> buffered
            { kind: 'tick', dt: 200 }, // delayed repeatOk ignored in wrong()
          ],
        }),
      },
      {
        name: 'default WaitOptions rejects immediate stray and repeat strike',
        enters: ['default-opts-used'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 2, // C3+C4
          useDefaultOpts: true,
          startTime: 100,
          startWithRestart: false,
          actions: [
            { kind: 'input', midi: 48, dt: 50, source: 'midi' }, // C3 hits
            { kind: 'input', midi: 48, dt: 50, source: 'midi' }, // repeatOk defaults false -> wrong
            { kind: 'input', midi: 42, dt: 50, source: 'midi' }, // strayDelay defaults false -> wrong
          ],
        }),
      },
    ],
  },
  resolve: resolveHistory,
  model: simulatePlan,
  reached: collectStates,
  driver: runSessionDriver,
  check: (plan, observations, expected) => {
    const { errorObs, stepObs } = traceStepsFrom(observations)
    if (errorObs) return violation('error', `unexpected error: ${String(errorObs.value)}`, 'step and timing')

    for (let i = 0; i < plan.actions.length; i++) {
      const actual = stepObs.get(i)
      if (!actual) continue
      const exp = expected.steps[i]
      const cmp =
        differs(`step:${i}`, 'step and timing', actual.index, exp.index, 'step index differs') ??
        differs(`step:${i}`, 'step and timing', actual.started, exp.started, 'started state differs') ??
        differs(`step:${i}`, 'step and timing', actual.wrongCount, exp.wrongCount, 'wrongCount differs') ??
        differs(`step:${i}`, 'step and timing', actual.graceMisses, exp.graceMisses, 'graceMisses differs') ??
        differs(`step:${i}`, 'step and timing', actual.stepMissed, exp.stepMissed, 'stepMissed differs') ??
        differs(`step:${i}`, 'step and timing', actual.expected, exp.expected, 'expected pitches differ') ??
        differs(`step:${i}`, 'step and timing', actual.feedback, exp.feedback, 'feedback differs') ??
        differs(`step:${i}`, 'step and timing', actual.judgements, exp.judgements, 'judgements differ')
      if (cmp) return cmp
    }
    return pass
  },
  calibrations: [
    {
      name: 'misattribute delayed wrong to later step',
      law: 'step and timing',
      history: { constructed: 'delayed wrong expires after advancing past strike step' },
      corrupt: (trace) =>
        trace.map((obs) => {
          if (obs.checkpoint !== 'step:3') return obs
          const snap = obs.value as StepSnapshot
          return { ...obs, value: { ...snap, judgements: snap.judgements.map((j) => ({ ...j, step: j.step + 1 })) } }
        }),
    },
  ],
})

// ── Law 3: Long-note holds and early releases ────────────────────────────────

oracleProperty({
  id: 'wait-holds',
  owns: ['src/practice/session.ts'],
  law: {
    statement:
      'For every completed step whose duration and gap are at least two quarter-note equivalents and at least one long note comes from a noteOff source, the session holds up to 1,500 ms until tick reaches until, a held pitch is released (counting short iff before until), or an upcoming pitch arrives; wrong keys never finish a hold silently.',
    authority:
      'packages/core/src/practice/session.ts#L21-L26, #L268; packages/core/src/input/events.ts#L16; packages/core/src/practice/session.test.ts#L91-L176',
    limits: 'Loop-end hold gap truncation and pre-completion chord releases remain open.',
  },
  histories: {
    arbitrary: waitHistoryArb,
    runs: RUNS,
    fixedSeeds: [...FIXED_SEEDS],
    bases: BASES,
    states: ['hold-short-release', 'hold-completed', 'hold-interrupted-next', 'wrong-during-final-hold'],
    measured: ALL_STATES,
    constructed: [
      {
        name: 'hold short release, next-note interruption, and hold completion',
        enters: ['hold-short-release', 'hold-interrupted-next', 'hold-completed'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 1, // C3:2 G3:2 G3:2 C3:4
          useDefaultOpts: false,
          carryMs: 450,
          wrongDelayMs: 350,
          strayDelay: false,
          repeatOk: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 48, dt: 50, source: 'midi' }, // C3 hold
            { kind: 'tick', dt: 300 }, // mid-hold for holdProgress
            { kind: 'release', midi: 48, dt: 100, source: 'midi' }, // short release -> step 1 & feedback short
            { kind: 'input', midi: 55, dt: 50, source: 'midi' }, // G3 hold (step 1)
            { kind: 'input', midi: 55, dt: 100, source: 'midi' }, // next G3 interrupts hold -> step 2 hold
            { kind: 'tick', dt: 1600 }, // completes step 2 hold -> step 3
          ],
        }),
      },
      {
        name: 'exact hold until boundary on release and tick',
        enters: ['hold-completed'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 2, // bpm 60; step 2 is C4+E4+A4 whole chord = exact 1500 ms hold
          useDefaultOpts: false,
          carryMs: 450,
          wrongDelayMs: 350,
          strayDelay: false,
          repeatOk: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 48, dt: 0, source: 'midi' },
            { kind: 'input', midi: 60, dt: 0, source: 'midi' },
            { kind: 'input', midi: 50, dt: 0, source: 'midi' },
            { kind: 'input', midi: 60, dt: 0, source: 'midi' },
            { kind: 'input', midi: 67, dt: 0, source: 'midi' },
            { kind: 'input', midi: 60, dt: 0, source: 'midi' },
            { kind: 'input', midi: 64, dt: 0, source: 'midi' },
            { kind: 'input', midi: 69, dt: 0, source: 'midi' }, // holding [t..t+1500]
            { kind: 'tick', dt: 500 }, // holdProgress = 1/3
            { kind: 'release', midi: 60, dt: 1000, source: 'midi' }, // e.tMs === h.until (shortCount stays 0)
            { kind: 'restart' },
            { kind: 'input', midi: 48, dt: 0, source: 'midi' },
            { kind: 'input', midi: 60, dt: 0, source: 'midi' },
            { kind: 'input', midi: 50, dt: 0, source: 'midi' },
            { kind: 'input', midi: 60, dt: 0, source: 'midi' },
            { kind: 'input', midi: 67, dt: 0, source: 'midi' },
            { kind: 'input', midi: 60, dt: 0, source: 'midi' },
            { kind: 'input', midi: 64, dt: 0, source: 'midi' },
            { kind: 'input', midi: 69, dt: 0, source: 'midi' },
            { kind: 'tick', dt: 1500 }, // nowMs === h.until (completes hold)
          ],
        }),
      },
      {
        name: 'wrong key during final hold breaks clean pass',
        enters: ['wrong-during-final-hold'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 1,
          useDefaultOpts: false,
          carryMs: 450,
          wrongDelayMs: 350,
          strayDelay: false,
          repeatOk: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 48, dt: 50, source: 'midi' },
            { kind: 'release', midi: 48, dt: 1500, source: 'midi' },
            { kind: 'input', midi: 55, dt: 50, source: 'midi' },
            { kind: 'release', midi: 55, dt: 1500, source: 'midi' },
            { kind: 'input', midi: 55, dt: 50, source: 'midi' },
            { kind: 'release', midi: 55, dt: 1500, source: 'midi' },
            { kind: 'input', midi: 48, dt: 50, source: 'midi' }, // final whole C3 holding
            { kind: 'input', midi: 66, dt: 100, source: 'midi' }, // wrong Fis4 during final hold
            { kind: 'tick', dt: 1600 },
          ],
        }),
      },
    ],
  },
  resolve: resolveHistory,
  model: simulatePlan,
  reached: collectStates,
  driver: runSessionDriver,
  check: (plan, observations, expected) => {
    const { errorObs, stepObs } = traceStepsFrom(observations)
    if (errorObs) return violation('error', `unexpected error: ${String(errorObs.value)}`, 'holds')

    for (let i = 0; i < plan.actions.length; i++) {
      const actual = stepObs.get(i)
      if (!actual) continue
      const exp = expected.steps[i]
      const cmp =
        differs(`step:${i}`, 'holds', actual.holding, exp.holding, 'holding state differs') ??
        differs(`step:${i}`, 'holds', actual.holdProgress, exp.holdProgress, 'holdProgress differs') ??
        differs(`step:${i}`, 'holds', actual.shortCount, exp.shortCount, 'shortCount differs') ??
        differs(`step:${i}`, 'holds', actual.feedback, exp.feedback, 'feedback differs around hold') ??
        differs(`step:${i}`, 'holds', actual.index, exp.index, 'index differs around hold') ??
        differs(`step:${i}`, 'holds', actual.wrongCount, exp.wrongCount, 'wrongCount differs during hold')
      if (cmp) return cmp
    }
    return pass
  },
  calibrations: [
    {
      name: 'drop shortCount on early release',
      law: 'holds',
      history: { constructed: 'hold short release, next-note interruption, and hold completion' },
      corrupt: (trace) =>
        trace.map((obs) => {
          if (obs.checkpoint !== 'step:2') return obs
          const snap = obs.value as StepSnapshot
          return { ...obs, value: { ...snap, shortCount: 0 } }
        }),
    },
  ],
})

// ── Law 4: Pass result integrity ─────────────────────────────────────────────

oracleProperty({
  id: 'wait-pass-result',
  owns: ['src/practice/session.ts'],
  law: {
    statement:
      'For every completed non-empty pass, onPass emits once with clean === (wrong === 0), floored first-try step percent (100 iff wrong === 0), sorted unique missedBars, unverified mic-masked notes, short releases, hinted step count, durationMs, and from metadata iff partial.',
    authority:
      'packages/core/src/practice/session.ts#L7-L14, #L79-L101; packages/core/src/practice/score.ts#L17-L21; packages/core/src/practice/session.test.ts#L81-L89, #L234-L331, #L481-L498',
    limits: 'Negative durationMs on out-of-order mixed-source timestamps remains open.',
  },
  histories: {
    arbitrary: waitHistoryArb,
    runs: RUNS,
    fixedSeeds: [...FIXED_SEEDS],
    bases: BASES,
    states: ['clean-pass', 'imperfect-pass', 'partial-pass', 'loop-completed-pass', 'mic-unverified'],
    measured: ALL_STATES,
    constructed: [
      {
        name: 'clean pass with hinted step and mic unverified octave',
        enters: ['clean-pass', 'mic-unverified'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 2, // C3+C4, D3+C4+G4, C4+E4+A4
          useDefaultOpts: false,
          carryMs: 450,
          wrongDelayMs: 350,
          strayDelay: false,
          repeatOk: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'markHinted' },
            { kind: 'markHinted' },
            { kind: 'input', midi: 48, dt: 50, source: 'mic' },
            { kind: 'input', midi: 60, dt: 20, source: 'mic' }, // masked by C3 (+12)
            { kind: 'input', midi: 50, dt: 50, source: 'mic' },
            { kind: 'input', midi: 60, dt: 20, source: 'mic' },
            { kind: 'input', midi: 67, dt: 20, source: 'mic' },
            { kind: 'input', midi: 60, dt: 50, source: 'mic' },
            { kind: 'input', midi: 64, dt: 20, source: 'mic' },
            { kind: 'input', midi: 69, dt: 20, source: 'mic' },
          ],
        }),
      },
      {
        name: 'imperfect partial seek pass with missed bar',
        enters: ['imperfect-pass', 'partial-pass'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 0, // 5 steps: 0..3 bar 1, 4 bar 2
          useDefaultOpts: false,
          carryMs: 450,
          wrongDelayMs: 350,
          strayDelay: false,
          repeatOk: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'seek', beat: 2 }, // starts at step 2 (E3, bar 1)
            { kind: 'input', midi: 52, dt: 50, source: 'midi' }, // E3
            { kind: 'input', midi: 66, dt: 50, source: 'midi' }, // wrong on F3 (bar 1)
            { kind: 'input', midi: 53, dt: 50, source: 'midi' }, // F3
            { kind: 'input', midi: 55, dt: 50, source: 'midi' }, // G3 -> completes partial pass
          ],
        }),
      },
      {
        name: 'completed loopRange pass reports toBar',
        enters: ['loop-completed-pass'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 0,
          useDefaultOpts: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'loopRange', fromBeat: 0, toBeat: 3 },
            { kind: 'input', midi: 48, dt: 50, source: 'midi' },
            { kind: 'input', midi: 50, dt: 50, source: 'midi' },
            { kind: 'input', midi: 52, dt: 50, source: 'midi' },
          ],
        }),
      },
    ],
  },
  resolve: resolveHistory,
  model: simulatePlan,
  reached: collectStates,
  driver: runSessionDriver,
  check: (plan, observations, expected) => {
    const { errorObs, stepObs } = traceStepsFrom(observations)
    if (errorObs) return violation('error', `unexpected error: ${String(errorObs.value)}`, 'pass result')

    for (let i = 0; i < plan.actions.length; i++) {
      const actual = stepObs.get(i)
      if (!actual) continue
      const exp = expected.steps[i]
      const cmp =
        differs(`step:${i}`, 'pass result', actual.unverified, exp.unverified, 'unverified count differs') ??
        differs(`step:${i}`, 'pass result', actual.passes, exp.passes, 'emitted PassResult differs')
      if (cmp) return cmp
    }
    return pass
  },
  calibrations: [
    {
      name: 'award 100 percent on imperfect pass',
      law: 'pass result',
      history: { constructed: 'imperfect partial seek pass with missed bar' },
      corrupt: (trace) =>
        trace.map((obs) => {
          if (obs.checkpoint !== 'step:4') return obs
          const snap = obs.value as StepSnapshot
          return { ...obs, value: { ...snap, passes: snap.passes.map((p) => ({ ...p, percent: 100 })) } }
        }),
    },
  ],
})

// ── Law 5: Range selection and reset ─────────────────────────────────────────

oracleProperty({
  id: 'wait-ranges',
  owns: ['src/practice/session.ts'],
  law: {
    statement:
      'For every beat and range [fromBeat, toBeat), seek(beat) starts at the first step at or after beat and clamps past-end seeks to the last step while keeping partial, loopRange selects only steps with fromBeat <= start < toBeat, again repeats the active slice, and restart resets to the full stage.',
    authority: 'packages/core/src/practice/session.ts#L384-L421; packages/core/src/practice/session.test.ts#L272-L331, #L500-L537',
    limits: 'Empty slices start finished and emit no PassResult.',
  },
  histories: {
    arbitrary: waitHistoryArb,
    runs: RUNS,
    fixedSeeds: [...FIXED_SEEDS],
    bases: BASES,
    states: ['seek-middle', 'seek-past-end', 'loop-non-empty', 'loop-empty', 'again-after-seek', 'again-repeat'],
    measured: ALL_STATES,
    constructed: [
      {
        name: 'seek middle, tolerance edge, again after seek, seek past end, and restart',
        enters: ['seek-middle', 'again-after-seek', 'seek-past-end', 'loop-non-empty'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 0, // beats 0, 1, 2, 3, 4
          useDefaultOpts: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'seek', beat: 2 + 1e-6 }, // exact st.start >= beat - 1e-6 edge
            { kind: 'input', midi: 52, dt: 50, source: 'midi' }, // advance index to 3 so again() must rewind to 2
            { kind: 'again' }, // repeats seeked position
            { kind: 'loopRange', fromBeat: 2 + 1e-6, toBeat: 4 + 1e-6 }, // exact from/to tolerance edges
            { kind: 'seek', beat: 12 }, // past last step (beat 4) -> clamps to last step
            { kind: 'restart' },
          ],
        }),
      },
      {
        name: 'rest bar empty loop, non-empty loop at tolerance edge, and again',
        enters: ['loop-empty', 'loop-non-empty', 'again-repeat'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 3, // notes at beats 4, 5, 6; bar 1 [0, 4) is rests
          useDefaultOpts: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'loopRange', fromBeat: 0, toBeat: 4 }, // empty rest bar
            { kind: 'again' }, // repeats empty [0, 4)
            { kind: 'loopRange', fromBeat: 4 + 1e-6, toBeat: 8 },
            { kind: 'input', midi: 60, dt: 50, source: 'midi' },
            { kind: 'again' }, // repeats bar 2
          ],
        }),
      },
    ],
  },
  resolve: resolveHistory,
  model: simulatePlan,
  reached: collectStates,
  driver: runSessionDriver,
  check: (plan, observations, expected) => {
    const { errorObs, stepObs } = traceStepsFrom(observations)
    if (errorObs) return violation('error', `unexpected error: ${String(errorObs.value)}`, 'ranges')

    for (let i = 0; i < plan.actions.length; i++) {
      const actual = stepObs.get(i)
      if (!actual) continue
      const exp = expected.steps[i]
      const cmp =
        differs(`step:${i}`, 'ranges', actual.fromIndex, exp.fromIndex, 'fromIndex differs') ??
        differs(`step:${i}`, 'ranges', actual.toIndex, exp.toIndex, 'toIndex differs') ??
        differs(`step:${i}`, 'ranges', actual.fromBeat, exp.fromBeat, 'fromBeat differs') ??
        differs(`step:${i}`, 'ranges', actual.toBeat, exp.toBeat, 'toBeat differs') ??
        differs(`step:${i}`, 'ranges', actual.partial, exp.partial, 'partial differs') ??
        differs(`step:${i}`, 'ranges', actual.finished, exp.finished, 'finished differs') ??
        differs(`step:${i}`, 'ranges', actual.beat, exp.beat, 'beat differs')
      if (cmp) return cmp
    }
    return pass
  },
  calibrations: [
    {
      name: 'expand empty rest-bar loop to include rest-of-piece',
      law: 'ranges',
      history: { constructed: 'rest bar empty loop, non-empty loop at tolerance edge, and again' },
      corrupt: (trace) =>
        trace.map((obs) => {
          if (obs.checkpoint !== 'step:0') return obs
          const snap = obs.value as StepSnapshot
          return { ...obs, value: { ...snap, toIndex: snap.fromIndex + 3 } }
        }),
    },
  ],
})

// ── Law 6: No throw on valid input ───────────────────────────────────────────

oracleProperty({
  id: 'wait-no-throw',
  owns: ['src/practice/session.ts'],
  law: {
    statement: 'For every valid lesson, stage (including empty stages), WaitOptions, and sequence of public WaitSession calls, no method throws.',
    authority: 'Public TypeScript API of WaitSession in packages/core/src/practice/session.ts#L106-L451',
    limits: 'Assumes finite numeric beats and timestamps and valid MIDI numbers.',
  },
  histories: {
    arbitrary: waitHistoryArb,
    runs: RUNS,
    fixedSeeds: [...FIXED_SEEDS],
    bases: BASES,
    states: ['empty-stage'],
    measured: ALL_STATES,
    constructed: [
      {
        name: 'empty stage with full range and input calls',
        enters: ['empty-stage'],
        build: (base): WaitHistory => ({
          ...base,
          lessonIdx: 5, // empty R stage on L-only lesson
          useDefaultOpts: false,
          startTime: 100,
          startWithRestart: true,
          actions: [
            { kind: 'input', midi: 60, dt: 50, source: 'midi' },
            { kind: 'release', midi: 60, dt: 50, source: 'midi' },
            { kind: 'tick', dt: 100 },
            { kind: 'markHinted' },
            { kind: 'seek', beat: 4 },
            { kind: 'loopRange', fromBeat: 0, toBeat: 4 },
            { kind: 'again' },
            { kind: 'restart' },
          ],
        }),
      },
    ],
  },
  resolve: resolveHistory,
  model: simulatePlan,
  reached: collectStates,
  driver: runSessionDriver,
  check: (_plan, observations) => {
    const { errorObs } = traceStepsFrom(observations)
    if (errorObs) return violation('error', `WaitSession threw: ${String(errorObs.value)}`, 'no throw on valid input')
    return pass
  },
  calibrations: [
    {
      name: 'reject thrown error from driver',
      law: 'no throw on valid input',
      history: { constructed: 'empty stage with full range and input calls' },
      driver: (_plan, observe) => {
        observe('error', new Error('simulated crash'))
      },
    },
  ],
})

// Keep masked referenced cleanly by the oracle file alongside WaitSession
export { masked }
