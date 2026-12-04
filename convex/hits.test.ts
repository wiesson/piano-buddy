/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import rateLimiter from '@convex-dev/rate-limiter/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'
import { prepareShare, sha256 } from '../packages/core/src/music/hits'
import { decodePiece, encodePieceRaw, type SharePiece } from '../packages/core/src/music/pianoShare'

const modules = import.meta.glob('./**/*.ts')
const SECRET = 'test-secret-1234567890'

function setup() {
  const t = convexTest(schema, modules)
  rateLimiter.register(t)
  return t
}

const tune = (title: string, shift = 0, extra: Partial<SharePiece> = {}): SharePiece => ({
  title,
  bpm: 96,
  notes: [
    { midi: 60 + shift, beat: 0, dur: 1, velocity: 80, hand: 'R' },
    { midi: 64 + shift, beat: 1, dur: 1, velocity: 80, hand: 'R' },
  ],
  ...extra,
})
const prep = (p: SharePiece) => prepareShare(encodePieceRaw(p))

let n = 0
const id = async (label: string) => sha256(`${label}-${n}`)
const gate = async (device: string, ip = 'ip-1') => ({ secret: SECRET, device: await id(device), ip: await id(ip) })

beforeEach(() => {
  n += 1
  vi.stubEnv('HITS_SECRET', SECRET)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Kurzlinks', () => {
  it('findet ein geteiltes Stück über die kurze ID wieder, dasselbe Stück bekommt dieselbe ID', async () => {
    const t = setup()
    const piece = await prep(tune('Morgen', 0, { model: 'Claude Sonnet', handle: 'wiesson' }))
    const a = await t.mutation(api.hits.share, { ...(await gate('a')), piece })
    const b = await t.mutation(api.hits.share, { ...(await gate('b', 'ip-2')), piece })
    if (!a.ok || !b.ok) throw new Error('share failed')
    expect(b.id).toBe(a.id)
    expect(a.id).toMatch(/^[a-z2-9]{6}$/)
    const found = await t.query(api.hits.piece, { id: a.id })
    expect(found).toMatchObject({ title: 'Morgen', model: 'Claude Sonnet', handle: 'wiesson', code: piece.code })
    expect(await t.query(api.hits.piece, { id: 'zzzzzz' })).toBeNull()
    expect(await t.query(api.hits.piece, { id: '../etc' })).toBeNull()
  })

  it('nimmt ohne Geheimnis des Workers nichts an', async () => {
    const t = setup()
    const piece = await prep(tune('Morgen'))
    await expect(t.mutation(api.hits.share, { ...(await gate('a')), secret: 'falsch', piece })).rejects.toThrow()
  })

  it('bremst ein Gerät, das sehr viele Stücke teilt', async () => {
    const t = setup()
    const g = await gate('a')
    const results = []
    for (let i = 0; i < 32; i++) results.push(await t.mutation(api.hits.share, { ...g, piece: await prep(tune(`Stück ${i}`, i % 20, { bpm: 60 + i })) }))
    expect(results.filter((r) => r.ok)).toHaveLength(30)
    expect(results.at(-1)).toEqual({ ok: false, reason: 'rate' })
  })
})

describe('Song des Monats', () => {
  it('ordnet Einreichungen nach Berliner Zeit dem Monat zu', async () => {
    const t = setup()
    // 30.11. 23:30 UTC ist in Berlin schon der 1. Dezember
    vi.setSystemTime(new Date('2026-11-30T23:30:00Z'))
    const r = await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Mitternacht')) })
    expect(r).toMatchObject({ ok: true, month: '2026-12' })
    expect(await t.query(api.hits.board, { month: '2026-12' })).toHaveLength(1)
    expect(await t.query(api.hits.board, { month: '2026-11' })).toHaveLength(0)
  })

  it('nimmt dieselben Noten nur einmal im Monat an, auch unter neuem Titel', async () => {
    const t = setup()
    const first = await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Original')) })
    expect(first).toMatchObject({ ok: true, already: false })
    const again = await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Original')) })
    expect(again).toMatchObject({ ok: true, already: true })
    const copy = await t.mutation(api.hits.submit, { ...(await gate('b', 'ip-2')), piece: await prep(tune('Kopie')) })
    // Geteilt ist die Kopie trotzdem: Sie bekommt ihren Kurzlink, nur keinen Eintrag
    expect(copy).toMatchObject({ ok: false, reason: 'duplicate', id: expect.stringMatching(/^[a-z2-9]{6}$/) })
    expect(await t.query(api.hits.board, { month: '2026-12' })).toHaveLength(1)
    // Im nächsten Monat darf es wieder antreten
    vi.setSystemTime(new Date('2027-01-02T12:00:00Z'))
    expect(await t.mutation(api.hits.submit, { ...(await gate('b', 'ip-2')), piece: await prep(tune('Kopie')) })).toMatchObject({ ok: true, month: '2027-01' })
  })

  it('zählt je Gerät und Eintrag genau ein +1 und nur im laufenden Monat', async () => {
    const t = setup()
    const sub = await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Hit')) })
    if (!sub.ok) throw new Error('submit failed')
    const [entry] = await t.query(api.hits.board, { month: '2026-12' })
    const voter = await gate('voter', 'ip-3')
    expect(await t.mutation(api.hits.vote, { ...voter, entry: entry.entry })).toEqual({ ok: true, votes: 1, already: false })
    expect(await t.mutation(api.hits.vote, { ...voter, entry: entry.entry })).toEqual({ ok: true, votes: 1, already: true })
    expect(await t.mutation(api.hits.vote, { ...(await gate('other', 'ip-3')), entry: entry.entry })).toMatchObject({ votes: 2 })
    expect(await t.query(api.hits.voted, { month: '2026-12', device: voter.device })).toEqual([entry.entry])
    expect((await t.query(api.hits.top, { month: '2026-12' }))?.votes).toBe(2)

    vi.setSystemTime(new Date('2027-01-01T00:30:00+01:00'))
    expect(await t.mutation(api.hits.vote, { ...(await gate('late', 'ip-4')), entry: entry.entry })).toEqual({ ok: false, reason: 'closed' })
    expect(await t.mutation(api.hits.vote, { ...voter, entry: 'kein-eintrag' })).toEqual({ ok: false, reason: 'unknown' })
  })

  it('bremst Einreichungen je Gerät', async () => {
    const t = setup()
    const g = await gate('a')
    const results = []
    for (let i = 0; i < 6; i++) results.push(await t.mutation(api.hits.submit, { ...g, piece: await prep(tune(`Nr ${i}`, i)) }))
    expect(results.filter((r) => r.ok)).toHaveLength(5)
    // Am Limit ist das Stück trotzdem geteilt, nur nicht im Monat
    const last = results.at(-1)!
    expect(last).toMatchObject({ ok: false, reason: 'rate' })
    if (last.ok || !last.id) throw new Error('kein Kurzlink am Limit')
    expect(await t.query(api.hits.piece, { id: last.id })).toMatchObject({ title: 'Nr 5' })
    expect(await t.query(api.hits.board, { month: '2026-12' })).toHaveLength(5)
  })

  it('folgt beim erneuten Teilen vom selben Gerät der neuesten Fassung und behält die Stimmen', async () => {
    const t = setup()
    const first = await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Erst')) })
    if (!first.ok) throw new Error('submit failed')
    const [entry] = await t.query(api.hits.board, { month: '2026-12' })
    await t.mutation(api.hits.vote, { ...(await gate('fan', 'ip-5')), entry: entry.entry })
    const again = await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Später', 0, { handle: 'wiesson' })) })
    expect(again).toMatchObject({ ok: true, already: true })
    if (!again.ok) throw new Error('resubmit failed')
    expect(again.id).not.toBe(first.id)
    const board = await t.query(api.hits.board, { month: '2026-12' })
    expect(board).toHaveLength(1)
    expect(board[0]).toMatchObject({ title: 'Später', handle: 'wiesson', id: again.id, votes: 1 })
  })

  it('reicht vorher nur geteilte Stücke per Nachtrag ein, ohne Doppel', async () => {
    const t = setup()
    const shared = await t.mutation(api.hits.share, { ...(await gate('a')), piece: await prep(tune('Früher geteilt')) })
    if (!shared.ok) throw new Error('share failed')
    const { internal } = await import('./_generated/api')
    expect(await t.mutation(internal.hits.enterShared, { ids: [shared.id, 'zzzzzz'], dryRun: true })).toEqual([
      { id: shared.id, title: 'Früher geteilt', month: '2026-12', result: 'would enter' },
      { id: 'zzzzzz', result: 'unknown' },
    ])
    expect(await t.query(api.hits.board, { month: '2026-12' })).toHaveLength(0)
    await t.mutation(internal.hits.enterShared, { ids: [shared.id] })
    expect(await t.query(api.hits.board, { month: '2026-12' })).toHaveLength(1)
    const [again] = await t.mutation(internal.hits.enterShared, { ids: [shared.id] })
    expect(again.result).toMatch(/^already/)
  })

  it('zeigt ausgeblendete Stücke nirgends mehr', async () => {
    const t = setup()
    const sub = await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Spam')) })
    if (!sub.ok) throw new Error('submit failed')
    const { internal } = await import('./_generated/api')
    await t.mutation(internal.hits.hide, { id: sub.id })
    await t.mutation(internal.hits.hide, { id: sub.id })
    expect(await t.query(api.hits.piece, { id: sub.id })).toBeNull()
    expect(await t.query(api.hits.board, { month: '2026-12' })).toEqual([])
    expect(await t.query(api.hits.months, {})).toEqual([])
    // Wer es erneut teilt, bekommt keinen Kurzlink ins Leere
    expect(await t.mutation(api.hits.share, { ...(await gate('b', 'ip-2')), piece: await prep(tune('Spam')) })).toEqual({ ok: false, reason: 'hidden' })
    await t.mutation(internal.hits.hide, { id: sub.id, hidden: false })
    expect(await t.query(api.hits.months, {})).toEqual([{ month: '2026-12', entries: 1 }])
  })

  it('trägt per seedEntry ein Stück mit Modell und Handle ein, auch ein eingebautes, nur einmal', async () => {
    const t = setup()
    const { internal } = await import('./_generated/api')
    const code = encodePieceRaw(tune('Leuchtreklame'))
    const first = await t.mutation(internal.hits.seedEntry, { code, model: 'Claude', handle: '＠wiesson' })
    expect(first).toMatchObject({ result: 'entered', month: '2026-12', model: 'Claude', handle: 'wiesson' })
    expect(await t.query(api.hits.board, { month: '2026-12' })).toMatchObject([{ title: 'Leuchtreklame', model: 'Claude', handle: 'wiesson' }])
    expect(await t.mutation(internal.hits.seedEntry, { code, model: 'Claude' })).toMatchObject({ result: 'already' })
  })

  it('trägt per setFields Modell und Handle nach, Kurzlink und Stimmen bleiben', async () => {
    const t = setup()
    const { internal } = await import('./_generated/api')
    const sub = await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Funkenflug')) })
    if (!sub.ok) throw new Error('submit failed')
    const [entry] = await t.query(api.hits.board, { month: '2026-12' })
    await t.mutation(api.hits.vote, { ...(await gate('fan', 'ip-2')), entry: entry.entry })
    const r = await t.mutation(internal.hits.setFields, { id: sub.id, model: 'Claude', handle: '@wiesson' })
    expect(r).toMatchObject({ result: 'updated', model: 'Claude', handle: 'wiesson', entries: 1 })
    expect(await t.query(api.hits.board, { month: '2026-12' })).toMatchObject([{ id: sub.id, model: 'Claude', handle: 'wiesson', votes: 1 }])
    const found = await t.query(api.hits.piece, { id: sub.id })
    expect(found).toMatchObject({ model: 'Claude', handle: 'wiesson' })
    expect(await decodePiece(found!.code)).toMatchObject({ title: 'Funkenflug', model: 'Claude', handle: 'wiesson' })
    // Wer dieselbe Fassung später teilt, landet beim selben Kurzlink
    const again = await t.mutation(api.hits.share, { ...(await gate('b', 'ip-3')), piece: await prep(tune('Funkenflug', 0, { model: 'Claude', handle: 'wiesson' })) })
    expect(again).toMatchObject({ ok: true, id: sub.id })
  })

  it('lässt niemanden einen eingetragenen Eintrag von Arne übernehmen', async () => {
    const t = setup()
    const { internal } = await import('./_generated/api')
    await t.mutation(internal.hits.seedEntry, { code: encodePieceRaw(tune('Leuchtreklame')), model: 'Claude', handle: 'wiesson' })
    const takeover = await prep(tune('Übernommen', 0, { model: 'Fake', handle: 'fremd' }))
    // Der alte Seed-Schlüssel ist öffentlich berechenbar; er darf nichts mehr bewirken
    for (const device of [await sha256('hits:seed'), await sha256('seed')]) {
      const r = await t.mutation(api.hits.submit, { secret: SECRET, device, ip: await id('ip-x'), piece: takeover })
      expect(r).toMatchObject({ ok: false, reason: 'duplicate' })
    }
    await expect(t.mutation(api.hits.submit, { secret: SECRET, device: 'seed', ip: await id('ip-x'), piece: takeover })).rejects.toThrow()
    expect(await t.query(api.hits.board, { month: '2026-12' })).toMatchObject([{ title: 'Leuchtreklame', model: 'Claude', handle: 'wiesson' }])
  })

  it('zählt je Eintrag höchstens drei +1 aus einem Netz, egal wie viele Geräteschlüssel', async () => {
    const t = setup()
    await t.mutation(api.hits.submit, { ...(await gate('a')), piece: await prep(tune('Beliebt')) })
    const [entry] = await t.query(api.hits.board, { month: '2026-12' })
    const results = []
    for (let i = 0; i < 5; i++) results.push(await t.mutation(api.hits.vote, { ...(await gate(`fake-${i}`, 'ip-same')), entry: entry.entry }))
    expect(results.filter((r) => r.ok)).toHaveLength(3)
    expect(results.at(-1)).toEqual({ ok: false, reason: 'rate' })
    expect(await t.mutation(api.hits.vote, { ...(await gate('elsewhere', 'ip-other')), entry: entry.entry })).toMatchObject({ ok: true, votes: 4 })
  })

  it('nimmt kein +1 fürs eigene Stück', async () => {
    const t = setup()
    const author = await gate('a')
    await t.mutation(api.hits.submit, { ...author, piece: await prep(tune('Meins')) })
    const [entry] = await t.query(api.hits.board, { month: '2026-12' })
    expect(await t.mutation(api.hits.vote, { ...author, entry: entry.entry })).toEqual({ ok: false, reason: 'own' })
    expect((await t.query(api.hits.board, { month: '2026-12' }))[0].votes).toBe(0)
  })

  it('behält beim erneuten Teilen den Handle des Eintrags; ohne Handle kommt einer dazu', async () => {
    const t = setup()
    const g = await gate('a')
    await t.mutation(api.hits.submit, { ...g, piece: await prep(tune('Ohne', 0, { model: 'Claude' })) })
    await t.mutation(api.hits.submit, { ...g, piece: await prep(tune('Mit', 0, { handle: 'wiesson' })) })
    expect((await t.query(api.hits.board, { month: '2026-12' }))[0]).toMatchObject({ title: 'Mit', model: 'Claude', handle: 'wiesson' })
    await t.mutation(api.hits.submit, { ...g, piece: await prep(tune('Ohne Handle')) })
    await t.mutation(api.hits.submit, { ...g, piece: await prep(tune('Anderer', 0, { handle: 'fremd' })) })
    expect((await t.query(api.hits.board, { month: '2026-12' }))[0]).toMatchObject({ title: 'Anderer', handle: 'wiesson' })
  })
})
