import { HOUR, RateLimiter } from '@convex-dev/rate-limiter'
import { v } from 'convex/values'
import { components } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server'
import { sameHash } from './keys'
import { HEX_HASH, MONTH_KEY, SEED_DEVICE, monthKey, prepareShare } from '../packages/core/src/music/hits'
import { cleanField, cleanTitle, decodePiece, encodePieceRaw, parseHandle } from '../packages/core/src/music/pianoShare'

/**
 * Song des Monats: Kurzlinks für geteilte Stücke, Einreichungen und +1. Schreiben nur über den
 * App-Worker (worker/hits.ts): Er dekodiert den Code, hasht die IP und kennt HITS_SECRET. Lesen
 * ist öffentlich und live.
 */

declare const process: { env: Record<string, string | undefined> }

const DAY = 24 * HOUR
const limiter = new RateLimiter(components.rateLimiter, {
  shareDevice: { kind: 'token bucket', rate: 30, period: HOUR },
  shareIp: { kind: 'token bucket', rate: 120, period: HOUR },
  submitDevice: { kind: 'token bucket', rate: 5, period: DAY },
  submitIp: { kind: 'token bucket', rate: 20, period: DAY },
  voteIp: { kind: 'token bucket', rate: 50, period: DAY },
})

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const SHORT_ID = /^[a-z2-9]{6}$/
const BOARD_LIMIT = 300
/** So viele +1 je Eintrag aus einem Netz (IPv4 oder IPv6-/64): eine Familie, ein Büro, mehr nicht */
const VOTES_PER_NETWORK = 3

export const pieceArgs = v.object({
  code: v.string(),
  codeHash: v.string(),
  notesHash: v.string(),
  title: v.string(),
  bpm: v.number(),
  noteCount: v.number(),
  seconds: v.number(),
  model: v.optional(v.string()),
  handle: v.optional(v.string()),
})
const gate = { secret: v.string(), device: v.string(), ip: v.string() }
type Gate = { secret: string; device: string; ip: string }

function checkGate(g: Gate) {
  const secret = process.env.HITS_SECRET
  if (!secret || !sameHash(g.secret, secret)) throw new Error('forbidden')
  if (!HEX_HASH.test(g.device) || !HEX_HASH.test(g.ip)) throw new Error('bad request')
}

/** Der Worker prüft schon; hier nur, was Convex selbst nie speichern soll. */
function checkPiece(p: typeof pieceArgs.type) {
  const ok =
    /^r[A-Za-z0-9_-]{2,16383}$/.test(p.code) &&
    HEX_HASH.test(p.codeHash) &&
    HEX_HASH.test(p.notesHash) &&
    p.title === cleanTitle(p.title) &&
    p.title.length > 0 &&
    (p.model === undefined || p.model === cleanField(p.model)) &&
    (p.handle === undefined || /^[A-Za-z0-9_]{1,15}$/.test(p.handle))
  if (!ok) throw new Error('bad piece')
}

function newShortId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('')
}

/** Gleicher Code, gleicher Link: Ein Stück wird nur einmal gespeichert, egal wie oft es geteilt wird. */
type Limit = [name: 'shareDevice' | 'shareIp' | 'submitDevice' | 'submitIp' | 'voteIp', key: string]

/** Erst alle Grenzen prüfen, dann verbrauchen: Ein abgelehnter Aufruf kostet kein Kontingent. */
async function spend(ctx: MutationCtx, limits: Limit[]): Promise<boolean> {
  for (const [name, key] of limits) {
    if (!(await limiter.check(ctx, name, { key })).ok) return false
  }
  for (const [name, key] of limits) await limiter.limit(ctx, name, { key })
  return true
}

/** Speichert ein Stück oder findet es wieder; nur ein neues kostet Kontingent. */
async function storePiece(ctx: MutationCtx, g: Gate, p: typeof pieceArgs.type): Promise<Doc<'sharedPieces'> | 'rate' | 'hidden'> {
  const existing = await ctx.db
    .query('sharedPieces')
    .withIndex('by_codeHash', (q) => q.eq('codeHash', p.codeHash))
    .first()
  if (existing?.hidden) return 'hidden'
  if (existing) return existing
  if (!(await spend(ctx, [['shareDevice', g.device], ['shareIp', g.ip]]))) return 'rate'
  let shortId = newShortId()
  while (await ctx.db.query('sharedPieces').withIndex('by_shortId', (q) => q.eq('shortId', shortId)).first()) {
    shortId = newShortId()
  }
  const id = await ctx.db.insert('sharedPieces', { ...p, shortId, deviceHash: g.device, ipHash: g.ip, createdAt: Date.now() })
  return (await ctx.db.get(id))!
}

export const share = mutation({
  args: { ...gate, piece: pieceArgs },
  returns: v.union(
    v.object({ ok: v.literal(true), id: v.string() }),
    v.object({ ok: v.literal(false), reason: v.union(v.literal('rate'), v.literal('hidden')) }),
  ),
  handler: async (ctx, { piece, ...g }) => {
    checkGate(g)
    checkPiece(piece)
    const stored = await storePiece(ctx, g, piece)
    // Ein ausgeblendetes Stück bekommt keinen Kurzlink, der ins Leere führt
    return typeof stored === 'string' ? { ok: false as const, reason: stored } : { ok: true as const, id: stored.shortId }
  },
})

async function addEntry(ctx: MutationCtx, p: Doc<'sharedPieces'>, month: string, device: string, createdAt = Date.now()) {
  await ctx.db.insert('hitEntries', {
    pieceId: p._id,
    shortId: p.shortId,
    month,
    notesHash: p.notesHash,
    title: p.title,
    seconds: p.seconds,
    bpm: p.bpm,
    ...(p.model ? { model: p.model } : {}),
    ...(p.handle ? { handle: p.handle } : {}),
    votes: 0,
    deviceHash: device,
    createdAt,
  })
  const m = await ctx.db.query('hitMonths').withIndex('by_month', (q) => q.eq('month', month)).first()
  if (m) await ctx.db.patch(m._id, { entries: m.entries + 1 })
  else await ctx.db.insert('hitMonths', { month, entries: 1 })
}

/**
 * Teilt ein eigenes Stück und stellt es in den laufenden Monat. Dieselben Noten (auch unter neuem
 * Titel) nur einmal je Monat. Teilt dasselbe Gerät sie erneut, folgt der Eintrag der neuesten
 * Fassung (Titel, Modell, Handle, Kurzlink); die Stimmen bleiben. Am Tageslimit wird trotzdem
 * geteilt, nur der Eintrag fällt weg: Dann kommt `id` mit `ok: false` zurück.
 */
export const submit = mutation({
  args: { ...gate, piece: pieceArgs },
  returns: v.union(
    v.object({ ok: v.literal(true), id: v.string(), month: v.string(), already: v.boolean() }),
    v.object({
      ok: v.literal(false),
      reason: v.union(v.literal('rate'), v.literal('duplicate'), v.literal('hidden')),
      id: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { piece, ...g }) => {
    checkGate(g)
    checkPiece(piece)
    const month = monthKey(Date.now())
    const twin = await ctx.db
      .query('hitEntries')
      .withIndex('by_month_notes', (q) => q.eq('month', month).eq('notesHash', piece.notesHash))
      .first()
    // Ausgeblendete Noten bekommen auch keinen neuen Kurzlink
    if (twin?.hidden) return { ok: false as const, reason: 'hidden' as const }
    const stored = await storePiece(ctx, g, piece)
    if (typeof stored === 'string') return { ok: false as const, reason: stored }
    const id = stored.shortId
    if (twin) {
      // Nur wer den Eintrag angelegt hat, darf ihn ändern. Eingetragene von Arne (SEED_DEVICE) gehören keinem Browser.
      const owner = HEX_HASH.test(twin.deviceHash) && twin.deviceHash === g.device
      if (!owner) return { ok: false as const, reason: 'duplicate' as const, id }
      if (twin.pieceId !== stored._id) {
        await ctx.db.patch(twin._id, {
          pieceId: stored._id,
          shortId: stored.shortId,
          title: stored.title,
          seconds: stored.seconds,
          // Fehlt das Modell in der neuen Fassung, bleibt das alte stehen
          model: stored.model ?? twin.model,
          // Wem der Eintrag zugeschrieben ist, ändert sich nicht mehr: Die Stimmen gelten diesem Handle
          handle: twin.handle ?? stored.handle,
        })
      }
      return { ok: true as const, id, month, already: true }
    }
    if (
      !(await spend(ctx, [
        ['submitDevice', g.device],
        ['submitIp', g.ip],
      ]))
    ) {
      return { ok: false as const, reason: 'rate' as const, id }
    }
    await addEntry(ctx, stored, month, g.device)
    return { ok: true as const, id, month, already: false }
  },
})

/** +1, einmal je Gerät und Eintrag, nur im laufenden Monat. Nicht zurücknehmbar. */
export const vote = mutation({
  args: { ...gate, entry: v.string() },
  returns: v.union(
    v.object({ ok: v.literal(true), votes: v.number(), already: v.boolean() }),
    v.object({ ok: v.literal(false), reason: v.union(v.literal('rate'), v.literal('closed'), v.literal('unknown'), v.literal('own')) }),
  ),
  handler: async (ctx, { entry, ...g }) => {
    checkGate(g)
    const id = ctx.db.normalizeId('hitEntries', entry)
    const row = id && (await ctx.db.get(id))
    if (!row || row.hidden) return { ok: false as const, reason: 'unknown' as const }
    if (row.month !== monthKey(Date.now())) return { ok: false as const, reason: 'closed' as const }
    const mine = await ctx.db
      .query('hitVotes')
      .withIndex('by_entry_device', (q) => q.eq('entryId', row._id).eq('deviceHash', g.device))
      .first()
    if (mine) return { ok: true as const, votes: row.votes, already: true }
    // Kein +1 fürs eigene Stück
    if (row.deviceHash === g.device) return { ok: false as const, reason: 'own' as const }
    // Geräteschlüssel wählt der Browser selbst: Je Netz zählen nur wenige +1 für denselben Eintrag
    const fromNetwork = await ctx.db
      .query('hitVotes')
      .withIndex('by_entry_ip', (q) => q.eq('entryId', row._id).eq('ipHash', g.ip))
      .take(VOTES_PER_NETWORK)
    if (fromNetwork.length >= VOTES_PER_NETWORK) return { ok: false as const, reason: 'rate' as const }
    if (!(await spend(ctx, [['voteIp', g.ip]]))) return { ok: false as const, reason: 'rate' as const }
    await ctx.db.insert('hitVotes', { entryId: row._id, month: row.month, deviceHash: g.device, ipHash: g.ip, at: Date.now() })
    await ctx.db.patch(row._id, { votes: row.votes + 1 })
    return { ok: true as const, votes: row.votes + 1, already: false }
  },
})

// ——— Lesen, öffentlich ———

const pieceView = v.object({
  id: v.string(),
  code: v.string(),
  title: v.string(),
  bpm: v.number(),
  seconds: v.number(),
  noteCount: v.number(),
  model: v.optional(v.string()),
  handle: v.optional(v.string()),
})

/** Ein geteiltes Stück per Kurzlink; ausgeblendete und unbekannte gibt es nicht. */
export const piece = query({
  args: { id: v.string() },
  returns: v.union(pieceView, v.null()),
  handler: async (ctx, { id }) => {
    if (!SHORT_ID.test(id)) return null
    const p = await ctx.db.query('sharedPieces').withIndex('by_shortId', (q) => q.eq('shortId', id)).first()
    if (!p || p.hidden) return null
    return {
      id: p.shortId,
      code: p.code,
      title: p.title,
      bpm: p.bpm,
      seconds: p.seconds,
      noteCount: p.noteCount,
      ...(p.model ? { model: p.model } : {}),
      ...(p.handle ? { handle: p.handle } : {}),
    }
  },
})

const entryView = v.object({
  entry: v.string(),
  id: v.string(),
  title: v.string(),
  seconds: v.number(),
  bpm: v.number(),
  model: v.optional(v.string()),
  handle: v.optional(v.string()),
  votes: v.number(),
  createdAt: v.number(),
})

async function ranked(ctx: { db: QueryCtx['db'] }, month: string) {
  const rows = await ctx.db
    .query('hitEntries')
    .withIndex('by_month_votes', (q) => q.eq('month', month))
    .order('desc')
    // Ausgeblendete vor dem Abschneiden aussortieren, sonst verdrängen sie sichtbare Einträge
    .filter((q) => q.neq(q.field('hidden'), true))
    .take(BOARD_LIMIT)
  // Gleichstand: Wer früher eingereicht hat, steht vorn
  return rows.sort((a, b) => b.votes - a.votes || a.createdAt - b.createdAt)
}

const view = (r: Doc<'hitEntries'>) => ({
  entry: r._id as string,
  id: r.shortId,
  title: r.title,
  seconds: r.seconds,
  bpm: r.bpm,
  ...(r.model ? { model: r.model } : {}),
  ...(r.handle ? { handle: r.handle } : {}),
  votes: r.votes,
  createdAt: r.createdAt,
})

/** Rangliste eines Monats, nach +1 */
export const board = query({
  args: { month: v.string() },
  returns: v.array(entryView),
  handler: async (ctx, { month }) => (MONTH_KEY.test(month) ? (await ranked(ctx, month)).map(view) : []),
})

/** Der aktuelle Erste, für das Abzeichen auf /app/piano */
export const top = query({
  args: { month: v.string() },
  returns: v.union(entryView, v.null()),
  handler: async (ctx, { month }) => {
    if (!MONTH_KEY.test(month)) return null
    const first = (await ranked(ctx, month))[0]
    return first ? view(first) : null
  },
})

/** Einträge und +1 je Modell; das Modell zählt ohne Groß- und Kleinschreibung. */
export const models = query({
  args: { month: v.string() },
  returns: v.array(v.object({ model: v.union(v.string(), v.null()), entries: v.number(), votes: v.number() })),
  handler: async (ctx, { month }) => {
    if (!MONTH_KEY.test(month)) return []
    const groups = new Map<string, { model: string | null; entries: number; votes: number; names: Map<string, { count: number; first: number }> }>()
    for (const r of await ranked(ctx, month)) {
      const key = r.model?.toLowerCase() ?? ''
      const g = groups.get(key) ?? { model: r.model ?? null, entries: 0, votes: 0, names: new Map() }
      g.entries += 1
      g.votes += r.votes
      if (r.model) {
        const n = g.names.get(r.model)
        g.names.set(r.model, { count: (n?.count ?? 0) + 1, first: Math.min(n?.first ?? Infinity, r.createdAt) })
      }
      groups.set(key, g)
    }
    return [...groups.values()]
      .map((g) => ({
        // Angezeigt wird die häufigste Schreibweise, bei Gleichstand die zuerst eingereichte
        model: g.model === null ? null : [...g.names.entries()].sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)[0][0],
        entries: g.entries,
        votes: g.votes,
      }))
      .sort((a, b) => b.votes - a.votes || b.entries - a.entries)
  },
})

/** Monate mit Einreichungen, neueste zuerst */
export const months = query({
  args: {},
  returns: v.array(v.object({ month: v.string(), entries: v.number() })),
  handler: async (ctx) =>
    (await ctx.db.query('hitMonths').withIndex('by_month').order('desc').take(60))
      .filter((m) => m.entries > 0)
      .map((m) => ({ month: m.month, entries: m.entries })),
})

/** Was dieses Gerät im Monat eingereicht hat, für das Zeichen in der Stückliste (live, mit +1) */
export const mine = query({
  args: { month: v.string(), device: v.string() },
  returns: v.array(v.object({ entry: v.string(), id: v.string(), notesHash: v.string(), votes: v.number() })),
  handler: async (ctx, { month, device }) => {
    if (!MONTH_KEY.test(month) || !HEX_HASH.test(device)) return []
    const rows = await ctx.db
      .query('hitEntries')
      .withIndex('by_month_device', (q) => q.eq('month', month).eq('deviceHash', device))
      .take(BOARD_LIMIT)
    return rows.filter((r) => !r.hidden).map((r) => ({ entry: r._id as string, id: r.shortId, notesHash: r.notesHash, votes: r.votes }))
  },
})

/** Wofür dieses Gerät im Monat schon +1 gegeben hat (Hash wie im Worker: deviceHash aus @piano/core) */
export const voted = query({
  args: { month: v.string(), device: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, { month, device }) => {
    if (!MONTH_KEY.test(month) || !HEX_HASH.test(device)) return []
    const rows = await ctx.db
      .query('hitVotes')
      .withIndex('by_month_device', (q) => q.eq('month', month).eq('deviceHash', device))
      .take(BOARD_LIMIT)
    return rows.map((r) => r.entryId as string)
  },
})

// ——— Für Arne (Convex-Dashboard → Functions) ———

/** Zuletzt geteilte Stücke, mit Link */
export const recent = internalQuery({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db.query('sharedPieces').withIndex('by_created').order('desc').take(Math.min(limit ?? 50, 500))
    return rows.map((p) => ({
      url: `https://pianobuddy.fyi/app/s/${p.shortId}`,
      title: p.title,
      model: p.model,
      handle: p.handle,
      at: new Date(p.createdAt).toISOString(),
      hidden: p.hidden ?? false,
    }))
  },
})

/**
 * Nachtrag für Stücke, die vor dem automatischen Einreichen geteilt wurden: stellt sie in den Monat,
 * in dem sie geteilt wurden, ohne Tageslimit. `dryRun` zeigt nur, was passieren würde.
 * Dashboard → Functions → hits:enterShared, z. B. { "ids": ["abc234"], "dryRun": true }
 */
export const enterShared = internalMutation({
  args: { ids: v.array(v.string()), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { ids, dryRun = false }) => {
    const out: { id: string; title?: string; month?: string; result: string }[] = []
    for (const id of ids) {
      const p = await ctx.db.query('sharedPieces').withIndex('by_shortId', (q) => q.eq('shortId', id)).first()
      if (!p) {
        out.push({ id, result: 'unknown' })
        continue
      }
      const month = monthKey(p.createdAt)
      const row = { id, title: p.title, month }
      if (p.hidden) {
        out.push({ ...row, result: 'hidden' })
        continue
      }
      const twin = await ctx.db
        .query('hitEntries')
        .withIndex('by_month_notes', (q) => q.eq('month', month).eq('notesHash', p.notesHash))
        .first()
      if (twin) {
        out.push({ ...row, result: `already (${twin.shortId})` })
        continue
      }
      // Gleichstand entscheidet, wer früher dran war: also wann es geteilt wurde
      if (!dryRun) await addEntry(ctx, p, month, p.deviceHash, p.createdAt)
      out.push({ ...row, result: dryRun ? 'would enter' : 'entered' })
    }
    return out
  },
})

/**
 * Für Arne: stellt ein Stück (Code wie im Link) in den laufenden Monat, mit Modell und Handle, ohne
 * Grenzen und auch für eingebaute Stücke. Nur intern: Dashboard oder `npx convex run --prod`.
 * Argumente erzeugt `apps/app/scripts/seedArgs.ts`.
 */
export const seedEntry = internalMutation({
  args: { code: v.string(), model: v.optional(v.string()), handle: v.optional(v.string()) },
  handler: async (ctx, { code, model, handle }) => {
    const decoded = await decodePiece(code)
    const p = await prepareShare(
      encodePieceRaw({ ...decoded, model: cleanField(model) || decoded.model, handle: parseHandle(handle) || decoded.handle }),
    )
    const seed = SEED_DEVICE
    let stored = await ctx.db
      .query('sharedPieces')
      .withIndex('by_codeHash', (q) => q.eq('codeHash', p.codeHash))
      .first()
    if (!stored) {
      let shortId = newShortId()
      while (await ctx.db.query('sharedPieces').withIndex('by_shortId', (q) => q.eq('shortId', shortId)).first()) {
        shortId = newShortId()
      }
      const id = await ctx.db.insert('sharedPieces', { ...p, shortId, deviceHash: seed, ipHash: seed, createdAt: Date.now() })
      stored = (await ctx.db.get(id))!
    }
    // Ausgeblendetes holt nur hide({ hidden: false }) zurück, nicht dieser Weg
    if (stored.hidden) return { result: 'hidden', id: stored.shortId }
    const month = monthKey(Date.now())
    const twin = await ctx.db
      .query('hitEntries')
      .withIndex('by_month_notes', (q) => q.eq('month', month).eq('notesHash', p.notesHash))
      .first()
    if (twin) return { result: twin.hidden ? 'hidden' : 'already', id: twin.shortId, month, title: twin.title }
    await addEntry(ctx, stored, month, seed)
    return { result: 'entered', id: stored.shortId, month, title: stored.title, model: stored.model, handle: stored.handle }
  },
})

/**
 * Für Arne: trägt bei einem geteilten Stück Modell und Handle nach, im Code (Vorschau), im Stück und in
 * seinen Einreichungen. Kurzlink und Stimmen bleiben. Leerer Text löscht das Feld, fehlendes lässt es.
 */
export const setFields = internalMutation({
  args: { id: v.string(), model: v.optional(v.string()), handle: v.optional(v.string()) },
  handler: async (ctx, { id, model, handle }) => {
    const p = await ctx.db.query('sharedPieces').withIndex('by_shortId', (q) => q.eq('shortId', id)).first()
    if (!p) return { result: 'unknown' as const }
    const decoded = await decodePiece(p.code)
    const next = await prepareShare(
      encodePieceRaw({
        ...decoded,
        model: model === undefined ? decoded.model : cleanField(model),
        handle: handle === undefined ? decoded.handle : parseHandle(handle),
      }),
    )
    const clash = await ctx.db
      .query('sharedPieces')
      .withIndex('by_codeHash', (q) => q.eq('codeHash', next.codeHash))
      .first()
    if (clash && clash._id !== p._id) return { result: 'taken' as const, by: clash.shortId }
    const fields = { model: next.model, handle: next.handle }
    await ctx.db.patch(p._id, { code: next.code, codeHash: next.codeHash, ...fields })
    const entries = await ctx.db.query('hitEntries').withIndex('by_piece', (q) => q.eq('pieceId', p._id)).collect()
    for (const e of entries) await ctx.db.patch(e._id, fields)
    return { result: 'updated' as const, id, title: p.title, ...fields, entries: entries.length }
  },
})

/** Blendet ein Stück (Kurzlink-ID) samt seinen Einreichungen aus; `hidden: false` holt es zurück. */
export const hide = internalMutation({
  args: { id: v.string(), hidden: v.optional(v.boolean()) },
  handler: async (ctx, { id, hidden = true }) => {
    const p = await ctx.db.query('sharedPieces').withIndex('by_shortId', (q) => q.eq('shortId', id)).first()
    if (!p) return { ok: false, entries: 0 }
    await ctx.db.patch(p._id, { hidden })
    const entries = await ctx.db.query('hitEntries').withIndex('by_piece', (q) => q.eq('pieceId', p._id)).collect()
    for (const e of entries) {
      // Nur echte Wechsel zählen: zweimal ausblenden zieht nicht doppelt ab
      if ((e.hidden ?? false) === hidden) continue
      await ctx.db.patch(e._id, { hidden })
      const m = await ctx.db.query('hitMonths').withIndex('by_month', (q) => q.eq('month', e.month)).first()
      if (m) await ctx.db.patch(m._id, { entries: Math.max(0, m.entries + (hidden ? -1 : 1)) })
    }
    return { ok: true, entries: entries.length }
  },
})
