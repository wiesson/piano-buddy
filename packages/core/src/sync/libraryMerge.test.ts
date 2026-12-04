import { describe, expect, it } from 'vitest'
import { mergeLibrary, unsyncedPieces, versionOf, type RemoteEntry } from './libraryMerge'

type P = { id: string; savedAt: number; updatedAt?: number; title: string }
const p = (id: string, savedAt: number, title = id, updatedAt?: number): P => ({ id, savedAt, title, updatedAt })
const r = (piece: P): RemoteEntry<P> => ({ id: piece.id, version: versionOf(piece), piece })
const gone = (id: string, deletedAt: number): RemoteEntry<P> => ({ id, version: deletedAt, deletedAt, piece: null })

describe('Abgleich der Stücke des KI-Klaviers', () => {
  it('nimmt neue Stücke anderer Geräte auf, die neuesten oben', () => {
    const { pieces, changed } = mergeLibrary([p('a', 10)], [r(p('b', 20))], {}, 60)
    expect(changed).toBe(true)
    expect(pieces.map((x) => x.id)).toEqual(['b', 'a'])
  })

  it('ersetzt nur durch neuere Fassungen, auch wenn nur Modell oder Handle geändert sind', () => {
    const local = [p('a', 10, 'lokal')]
    expect(mergeLibrary(local, [r(p('a', 10, 'alt'))], {}, 60)).toEqual({ pieces: local, changed: false })
    expect(mergeLibrary(local, [r(p('a', 10, 'neu', 30))], {}, 60).pieces[0].title).toBe('neu')
  })

  it('entfernt Stücke, die anderswo gelöscht wurden, außer sie wurden hier danach geändert', () => {
    expect(mergeLibrary([p('a', 10)], [gone('a', 20)], {}, 60).pieces).toEqual([])
    expect(mergeLibrary([p('a', 30)], [gone('a', 20)], {}, 60).changed).toBe(false)
  })

  it('holt ein hier gelöschtes Stück nicht zurück, solange das Löschen noch nicht oben ist', () => {
    expect(mergeLibrary([], [r(p('a', 10))], { a: 15 }, 60).changed).toBe(false)
    // Eine neuere Fassung von einem anderen Gerät kommt trotzdem
    expect(mergeLibrary([], [r(p('a', 20))], { a: 15 }, 60).changed).toBe(true)
  })

  it('hält das Gerät bei seiner Grenze, ohne ständig neu zu schreiben', () => {
    const local = [p('a', 30), p('b', 20)]
    expect(mergeLibrary(local, [r(p('alt', 5))], {}, 2)).toEqual({ pieces: local, changed: false })
  })

  it('lädt hoch, was der Server von hier noch nicht hat, ohne eingebaute', () => {
    const local = [p('a', 10), p('b', 10, 'b', 40), p('ein', 0)]
    expect(unsyncedPieces(local, { a: 10, b: 10 }, (x) => x.id === 'ein').map((x) => x.id)).toEqual(['b'])
  })
})
