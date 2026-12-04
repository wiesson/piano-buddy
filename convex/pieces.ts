import { v, type Infer } from 'convex/values'
import type { Id } from './_generated/dataModel'
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server'
import { MAX_BEAT, MAX_DUR, MAX_NOTES } from '../packages/core/src/music/pianoShare'
import { pieceFields } from './schema'
import { requireDevice } from './sync'

/**
 * Stücke des KI-Klaviers je Profil: jedes Gerät lädt seine hoch und übernimmt die der anderen
 * (apps/app/src/sync/PiecesSync.tsx). Die neuere Fassung gewinnt (`updatedAt`), ein Löschen
 * gewinnt gegen alles, was nicht neuer ist.
 */

/** Mehr als ein Gerät lokal hält (60), damit nichts verloren geht, wenn mehrere Geräte schreiben */
export const MAX_PIECES = 200
export const MAX_BATCH = 20
const MAX_TITLE = 80
const MAX_FIELD = 60

const pieceValidator = v.object(pieceFields)
type PieceIn = Infer<typeof pieceValidator>

const between = (n: number, lo: number, hi: number) => Number.isFinite(n) && n >= lo && n <= hi

/** Dieselben Grenzen wie im Klavier (pieces.ts › isLibraryPiece), damit kein Müll im Profil landet */
export function validPiece(p: PieceIn): boolean {
  return (
    p.pieceId.length > 0 &&
    p.pieceId.length <= 64 &&
    p.title.trim() !== '' &&
    p.title.length <= MAX_TITLE &&
    between(p.bpm, 20, 240) &&
    p.notes.length > 0 &&
    p.notes.length <= MAX_NOTES &&
    p.notes.every(
      (n) => between(n.midi, 21, 108) && between(n.beat, 0, MAX_BEAT) && between(n.dur, 0.001, MAX_DUR) && between(n.velocity, 1, 127),
    ) &&
    (p.model ?? '').length <= MAX_FIELD &&
    (p.handle ?? '').length <= MAX_FIELD &&
    Number.isFinite(p.savedAt) &&
    Number.isFinite(p.updatedAt)
  )
}

const byPiece = (ctx: QueryCtx, profileId: Id<'profiles'>, pieceId: string) =>
  ctx.db
    .query('pieces')
    .withIndex('by_profile_piece', (q) => q.eq('profileId', profileId).eq('pieceId', pieceId))
    .unique()

const allOf = (ctx: QueryCtx, profileId: Id<'profiles'>) =>
  ctx.db
    .query('pieces')
    .withIndex('by_profile_piece', (q) => q.eq('profileId', profileId))
    .take(MAX_PIECES * 2)

/**
 * Neue oder geänderte Stücke hochladen und gelöschte melden. Ältere Fassungen als die gespeicherte
 * werden übersprungen (ein anderes Gerät war schneller). Ist das Profil voll, kommen keine neuen
 * Stücke dazu; geänderte schon.
 */
export const push = mutation({
  args: {
    token: v.string(),
    pieces: v.array(pieceValidator),
    removed: v.array(v.object({ pieceId: v.string(), at: v.number() })),
  },
  returns: v.object({ stored: v.number(), skipped: v.array(v.string()) }),
  handler: async (ctx, { token, pieces, removed }) => {
    if (pieces.length + removed.length > MAX_BATCH) throw new Error('Zu viele Stücke auf einmal')
    const { profileId } = await requireDevice(ctx, token)
    let active = (await allOf(ctx, profileId)).filter((r) => !r.deletedAt).length
    let stored = 0
    const skipped: string[] = []
    for (const p of pieces) {
      if (!validPiece(p)) {
        skipped.push(p.pieceId)
        continue
      }
      const piece = { ...p, title: p.title.trim() }
      const row = await byPiece(ctx, profileId, p.pieceId)
      if (row) {
        if (p.updatedAt <= row.updatedAt || (row.deletedAt !== undefined && row.deletedAt >= p.updatedAt)) continue
        if (row.deletedAt !== undefined) {
          if (active >= MAX_PIECES) {
            skipped.push(p.pieceId)
            continue
          }
          active++
        }
        await ctx.db.replace(row._id, { profileId, ...piece })
      } else {
        if (active >= MAX_PIECES) {
          skipped.push(p.pieceId)
          continue
        }
        await ctx.db.insert('pieces', { profileId, ...piece })
        active++
      }
      stored++
    }
    for (const r of removed) {
      const row = await byPiece(ctx, profileId, r.pieceId)
      if (!row || row.deletedAt !== undefined || row.updatedAt > r.at) continue
      await ctx.db.patch(row._id, { deletedAt: r.at, notes: [] })
      active--
    }
    return { stored, skipped }
  },
})

/** Alle Stücke des Profils samt Grabsteinen, live auf jedem Gerät. null = Gerät unbekannt. */
export const list = query({
  args: { token: v.string() },
  returns: v.union(v.null(), v.array(v.object({ ...pieceFields, deletedAt: v.optional(v.number()) }))),
  handler: async (ctx, { token }) => {
    const device = await requireDevice(ctx, token).catch(() => null)
    if (!device) return null
    const rows = await allOf(ctx, device.profileId)
    return rows.map(({ _id, _creationTime, profileId, ...p }) => p)
  },
})

/**
 * Beim Koppeln ziehen die Stücke eines aufgegebenen Profils mit um. Gibt es dasselbe Stück im
 * Ziel schon, bleibt die neuere Fassung.
 */
export async function movePieces(ctx: MutationCtx, from: Id<'profiles'>, to: Id<'profiles'>) {
  const rows = await ctx.db
    .query('pieces')
    .withIndex('by_profile_piece', (q) => q.eq('profileId', from))
    .collect()
  for (const r of rows) {
    const dup = await byPiece(ctx, to, r.pieceId)
    if (!dup) await ctx.db.patch(r._id, { profileId: to })
    else {
      const version = (x: typeof r) => Math.max(x.updatedAt, x.deletedAt ?? 0)
      if (version(r) > version(dup)) {
        const { _id, _creationTime, ...rest } = r
        await ctx.db.replace(dup._id, { ...rest, profileId: to })
      }
      await ctx.db.delete(r._id)
    }
  }
}
