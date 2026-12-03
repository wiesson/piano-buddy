import { CacheStorage, SplendidGrandPiano } from 'smplr'

/** Eine AudioContext-Instanz für Klang und Mikrofon: Ihre Uhr ist die gemeinsame Zeitbasis. */
let ctx: AudioContext | null = null

/**
 * Klangfarben desselben Flügels: `grand` ist trocken, so hören ihn Üben und Website. `stage` gibt
 * Präsenz, Druck und etwas Raum, `deep` dazu tiefen Bass, Obertöne aus dem Bass (damit tiefe Töne
 * auch auf Laptop-Lautsprechern tragen) und einen größeren Raum für Kopfhörer.
 */
export type Voice = 'grand' | 'stage' | 'deep'

type BusSpec = {
  lowHz: number
  lowDb: number
  mudDb: number
  presenceDb: number
  airDb: number
  harmonics: number
  reverbSeconds: number
  reverbMix: number
  threshold: number
  ratio: number
  attack: number
  release: number
  makeup: number
}

const SPECS: Record<Exclude<Voice, 'grand'>, BusSpec> = {
  stage: {
    lowHz: 110,
    lowDb: 2.5,
    mudDb: -2,
    presenceDb: 3,
    airDb: 2.5,
    harmonics: 0,
    reverbSeconds: 1.8,
    reverbMix: 0.14,
    threshold: -20,
    ratio: 3,
    attack: 0.015,
    release: 0.2,
    makeup: 1.7,
  },
  deep: {
    lowHz: 80,
    lowDb: 6,
    mudDb: -3,
    presenceDb: 2.5,
    airDb: 3,
    harmonics: 0.45,
    reverbSeconds: 2.6,
    reverbMix: 0.2,
    threshold: -24,
    ratio: 4,
    attack: 0.02,
    release: 0.25,
    makeup: 2,
  },
}

let voice: Voice = 'grand'
let grand: ReturnType<typeof SplendidGrandPiano> | null = null
let grandOut: GainNode | null = null
const buses = new Map<Voice, AudioNode>()
let master: GainNode | null = null

/** Summe aller Klangfarben vor dem Ausgang: zum Messen und, später, zum Aufnehmen. */
export function output(): AudioNode {
  const c = audioContext()
  if (!master) {
    master = c.createGain()
    master.connect(c.destination)
  }
  return master
}

function filter(c: AudioContext, type: BiquadFilterType, hz: number, gainDb = 0, q = 0.8) {
  const f = c.createBiquadFilter()
  f.type = type
  f.frequency.value = hz
  f.gain.value = gainDb
  f.Q.value = q
  return f
}

/** Dunkles, dekorreliertes Rauschen mit abklingender Hüllkurve: ein Raum ohne Download. */
function impulse(c: AudioContext, seconds: number): AudioBuffer {
  const rate = c.sampleRate
  const pre = Math.round(rate * 0.014)
  const len = Math.round(rate * seconds) + pre
  const buf = c.createBuffer(2, len, rate)
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch)
    let lp = 0
    for (let i = pre; i < len; i++) {
      lp += 0.32 * (Math.random() * 2 - 1 - lp)
      data[i] = lp * Math.pow(1 - (i - pre) / (len - pre), 2.6)
    }
  }
  return buf
}

/** Leicht asymmetrische Sättigung: gerade und ungerade Obertöne, warm statt kratzig. */
function saturation(c: AudioContext): WaveShaperNode {
  const shaper = c.createWaveShaper()
  const n = 2048
  const curve = new Float32Array(n)
  const drive = 3
  const bias = 0.12
  const norm = Math.tanh(drive * (1 + bias)) - Math.tanh(drive * bias)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    curve[i] = (Math.tanh(drive * (x + bias)) - Math.tanh(drive * bias)) / norm
  }
  shaper.curve = curve
  shaper.oversample = '4x'
  return shaper
}

function bus(c: AudioContext, kind: Exclude<Voice, 'grand'>): AudioNode {
  const existing = buses.get(kind)
  if (existing) return existing
  const s = SPECS[kind]
  const input = c.createGain()
  const eq = [
    filter(c, 'lowshelf', s.lowHz, s.lowDb),
    filter(c, 'peaking', 320, s.mudDb, 1),
    filter(c, 'peaking', 3200, s.presenceDb, 0.9),
    filter(c, 'highshelf', 10000, s.airDb),
  ]
  const comp = c.createDynamicsCompressor()
  comp.threshold.value = s.threshold
  comp.knee.value = 8
  comp.ratio.value = s.ratio
  comp.attack.value = s.attack
  comp.release.value = s.release
  const makeup = c.createGain()
  makeup.gain.value = s.makeup
  const limiter = c.createDynamicsCompressor()
  limiter.threshold.value = -3
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.002
  limiter.release.value = 0.08

  let node: AudioNode = input
  for (const f of eq) node = node.connect(f)
  node.connect(comp)

  const send = c.createGain()
  send.gain.value = s.reverbMix
  const room = c.createConvolver()
  room.buffer = impulse(c, s.reverbSeconds)
  node.connect(send).connect(room).connect(comp)

  if (s.harmonics > 0) {
    const body = c.createGain()
    body.gain.value = s.harmonics
    input
      .connect(filter(c, 'lowpass', 220, 0, 0.7))
      .connect(saturation(c))
      .connect(filter(c, 'highpass', 45, 0, 0.7))
      .connect(body)
      .connect(comp)
  }

  comp.connect(makeup).connect(limiter).connect(output())
  buses.set(kind, input)
  return input
}

function route(c: AudioContext) {
  if (!grandOut) return
  grandOut.disconnect()
  grandOut.connect(voice === 'grand' ? output() : bus(c, voice))
}

function grandPiano(c: AudioContext) {
  if (!grand) {
    grandOut = c.createGain()
    route(c)
    grand = SplendidGrandPiano(c, { storage: CacheStorage(), volume: 90, destination: grandOut })
  }
  return grand
}

export function getVoice(): Voice {
  return voice
}

/** Wechselt die Klangfarbe; was gerade klingt, verstummt. Wer weiterspielen will, plant neu. */
export function setVoice(next: Voice) {
  if (next === voice) return
  stopAll()
  voice = next
  if (ctx) route(ctx)
}

type AudioSessionType = 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record'

/** iOS: Ohne passende Audio-Session spielt Web Audio nicht bei stummgeschaltetem iPhone. */
export function setAudioSession(type: AudioSessionType) {
  const nav = navigator as Navigator & { audioSession?: { type: AudioSessionType } }
  if (nav.audioSession) nav.audioSession.type = type
}

export function audioContext(): AudioContext {
  if (!ctx) {
    setAudioSession('playback')
    ctx = new AudioContext({ latencyHint: 'interactive' })
  }
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

export function getPiano() {
  return grandPiano(audioContext())
}

/**
 * Geplante Töne mit ihrer Absage. smplr hält Töne, die mehr als 0,2 s in der Zukunft liegen, in
 * einer eigenen Warteschlange, die `piano.stop()` nicht leert: Ohne Absage spielten Vorspielen
 * und Player nach dem Anhalten weiter und überlagerten sich beim Springen.
 */
let pending: { stop: (time?: number) => void; end: number }[] = []

export function playNote(midi: number, duration = 0.6, when = 0, velocity = 80) {
  const p = getPiano()
  const c = audioContext()
  const at = when ? when : c.currentTime
  const stop = p.start({ note: midi, velocity, duration, time: at })
  if (pending.length > 256) pending = pending.filter((x) => x.end > c.currentTime)
  pending.push({ stop, end: at + duration + 1 })
}

/**
 * Ton klingt, solange die Taste gehalten wird, wie am Klavier: gibt die Funktion zum Loslassen
 * zurück. Ein kurzer Tipp klingt trotzdem mindestens 150 ms, sonst klingt er abgeschnitten.
 */
export function holdNote(midi: number, velocity = 80): () => void {
  const p = getPiano()
  const c = audioContext()
  const t0 = c.currentTime
  const stop = p.start({ note: midi, velocity, time: t0 })
  return () => stop(Math.max(c.currentTime, t0 + 0.15))
}

/** Alles verstummt sofort: geplante Töne abgesagt, klingende mit kurzem Ausklang */
export function stopAll() {
  const now = ctx?.currentTime
  for (const x of pending) x.stop(now)
  pending = []
  grand?.stop()
}

/**
 * Zeitpunkt auf der Audio-Uhr, an dem ein Ton zu `perfMs` (performance.now()) hörbar wird.
 * getOutputTimestamp verbindet beide Uhren samt Ausgabelatenz: Klick und Bild fallen zusammen.
 */
export function audioTimeAt(perfMs: number): number {
  const c = audioContext()
  const ts = c.getOutputTimestamp?.()
  if (ts?.performanceTime && ts.contextTime !== undefined) return ts.contextTime + (perfMs - ts.performanceTime) / 1000
  return c.currentTime + (perfMs - performance.now()) / 1000 - (c.outputLatency || c.baseLatency || 0)
}

/**
 * Metronom-Klick (kurz); betont auf der Eins. Geplant auf der Audio-Uhr. Gibt die Absage zurück:
 * Ein Klick, der noch nicht klang, bleibt dann stumm (Pause, neuer Durchgang).
 */
export function click(perfMs: number, accent = false): () => void {
  try {
    const c = audioContext()
    const t = Math.max(c.currentTime, audioTimeAt(perfMs))
    const osc = c.createOscillator()
    const gain = c.createGain()
    osc.frequency.value = accent ? 1760 : 1320
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(accent ? 0.32 : 0.18, t + 0.002)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05)
    osc.connect(gain).connect(c.destination)
    osc.start(t)
    osc.stop(t + 0.07)
    return () => {
      try {
        gain.disconnect()
      } catch {
        // schon vorbei
      }
    }
  } catch {
    // ohne Klick geht es auch
    return () => {}
  }
}
