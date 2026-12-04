/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import { MAX_PIECES } from './pieces'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const tokenA = 'a'.repeat(43)
const tokenB = 'b'.repeat(43)
const tokenC = 'c'.repeat(43)

const piece = (pieceId: string, over: Partial<Record<string, unknown>> = {}) => ({
  pieceId,
  title: `Stück ${pieceId}`,
  bpm: 96,
  notes: [{ midi: 60, beat: 0, dur: 1, velocity: 80, hand: 'R' as const }],
  savedAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  ...over,
})

const push = (t: ReturnType<typeof convexTest>, token: string, pieces: ReturnType<typeof piece>[], removed: { pieceId: string; at: number }[] = []) =>
  t.mutation(api.pieces.push, { token, pieces, removed })

async function setup() {
  const t = convexTest(schema, modules)
  await t.mutation(api.sync.register, { token: tokenA, label: 'Mac' })
  await t.mutation(api.sync.register, { token: tokenB, label: 'Fremd' })
  return t
}

describe('Stücke des KI-Klaviers im Profil', () => {
  it('zeigt Stücke nur dem eigenen Profil, einem unbekannten Gerät gar nichts', async () => {
    const t = await setup()
    await push(t, tokenA, [piece('p1', { model: 'Claude', handle: 'arne' })])
    expect(await t.query(api.pieces.list, { token: tokenA })).toEqual([expect.objectContaining({ pieceId: 'p1', model: 'Claude', handle: 'arne' })])
    expect(await t.query(api.pieces.list, { token: tokenB })).toEqual([])
    expect(await t.query(api.pieces.list, { token: tokenC })).toBeNull()
    await expect(push(t, tokenC, [piece('p2')])).rejects.toThrow()
  })

  it('übernimmt nur neuere Fassungen', async () => {
    const t = await setup()
    await push(t, tokenA, [piece('p1', { title: 'Neu', updatedAt: 2000 })])
    await push(t, tokenA, [piece('p1', { title: 'Alt', updatedAt: 1000 })])
    expect((await t.query(api.pieces.list, { token: tokenA }))?.[0].title).toBe('Neu')
    await push(t, tokenA, [piece('p1', { title: 'Neuer', updatedAt: 3000 })])
    expect((await t.query(api.pieces.list, { token: tokenA }))?.[0].title).toBe('Neuer')
  })

  it('löscht als Grabstein ohne Noten; nur eine spätere Fassung holt das Stück zurück', async () => {
    const t = await setup()
    await push(t, tokenA, [piece('p1', { updatedAt: 1000 })])
    await push(t, tokenA, [], [{ pieceId: 'p1', at: 2000 }])
    expect((await t.query(api.pieces.list, { token: tokenA }))?.[0]).toMatchObject({ deletedAt: 2000, notes: [] })
    await push(t, tokenA, [piece('p1', { updatedAt: 1500 })])
    expect((await t.query(api.pieces.list, { token: tokenA }))?.[0].deletedAt).toBe(2000)
    await push(t, tokenA, [piece('p1', { updatedAt: 2500 })])
    expect((await t.query(api.pieces.list, { token: tokenA }))?.[0].deletedAt).toBeUndefined()
  })

  it('ignoriert ein Löschen, das älter ist als die gespeicherte Fassung', async () => {
    const t = await setup()
    await push(t, tokenA, [piece('p1', { updatedAt: 3000 })])
    await push(t, tokenA, [], [{ pieceId: 'p1', at: 2000 }])
    expect((await t.query(api.pieces.list, { token: tokenA }))?.[0].deletedAt).toBeUndefined()
  })

  it('überspringt ungültige Stücke und begrenzt Stapel und Anzahl', async () => {
    const t = await setup()
    const res = await push(t, tokenA, [piece('bad', { bpm: 999 }), piece('leer', { notes: [] }), piece('ok')])
    expect(res).toEqual({ stored: 1, skipped: ['bad', 'leer'] })
    await expect(push(t, tokenA, Array.from({ length: 21 }, (_, i) => piece(`x${i}`)))).rejects.toThrow()
    for (let i = 1; i < MAX_PIECES; i += 20)
      await push(t, tokenA, Array.from({ length: Math.min(20, MAX_PIECES - i) }, (_, j) => piece(`n${i + j}`)))
    expect(await push(t, tokenA, [piece('zuviel')])).toEqual({ stored: 0, skipped: ['zuviel'] })
    // Gelöschte zählen nicht mit
    await push(t, tokenA, [], [{ pieceId: 'ok', at: Date.now() }])
    expect(await push(t, tokenA, [piece('passt')])).toEqual({ stored: 1, skipped: [] })
  })

  it('nimmt Stücke beim Koppeln ins neue Profil mit, bei gleichem Stück die neuere Fassung', async () => {
    const t = await setup()
    await push(t, tokenA, [piece('gemeinsam', { title: 'A', updatedAt: 1000 }), piece('nurA')])
    await push(t, tokenB, [piece('gemeinsam', { title: 'B', updatedAt: 2000 }), piece('nurB')])
    await t.mutation(api.sync.offerPairCode, { token: tokenA, code: 'ABCDEFGH' })
    expect(await t.mutation(api.sync.claimPairCode, { token: tokenB, code: 'ABCDEFGH', label: 'Fremd' })).toMatchObject({ ok: true })
    const list = (await t.query(api.pieces.list, { token: tokenA })) ?? []
    expect(list.map((p) => p.pieceId).sort()).toEqual(['gemeinsam', 'nurA', 'nurB'])
    expect(list.find((p) => p.pieceId === 'gemeinsam')?.title).toBe('B')
  })
})
