import { createParts } from '@ui-sdk/react/primitive'
import { displayNoteLabel } from '@piano/core/i18n/noteNames'
import { keyGeometry, keyRect, playableKeys, type KeyLayout } from './keyboardCanvas'
import { pianoKeys } from './pianoKeys'

const keyParts = createParts(pianoKeys, { root: 'div', key: 'button' })

/**
 * Unsichtbare Knöpfe exakt über den gezeichneten Tasten: Tastatur und Screenreader bedienen die
 * Klaviatur wie ein normales Bedienelement. Der Fokusring folgt der Tastenform (unten gerundet).
 */
export function KeyButtons({
  l,
  keyTop,
  keyH,
  label,
  home,
  describe = displayNoteLabel,
  onKey,
}: {
  l: KeyLayout
  keyTop: number
  keyH: number
  label: string
  /** Taste, auf der der Fokus beim Betreten landet */
  home: number
  /** Name einer Taste für den Screenreader */
  describe?: (midi: number) => string
  onKey: (midi: number) => (() => void) | void
}) {
  const geoW = keyGeometry(l.keyW - 2, false)
  const geoB = keyGeometry(l.keyW * 0.6, true)
  return (
    <keyParts.Root
      className="keys-a11y"
      style={{ top: keyTop, height: keyH }}
      aria-label={label}
      home={home}
      onPlay={(m: number) => {
        // Enter/Leertaste: ein Anschlag; losgelassen wird nach der Notenlänge, nicht nach 300 ms
        const r = onKey(m)
        if (r) window.setTimeout(r, 1800)
      }}
    >
      {playableKeys(l).map((m) => {
        const { x, w, black } = keyRect(l, m)
        const g = black ? geoB : geoW
        return (
          <keyParts.Key
            key={m}
            value={String(m)}
            className={`key-a11y ${black ? 'key-a11y-black' : ''}`}
            aria-label={describe(m)}
            // Weiße Tasten: nur der sichtbare Bereich unter den schwarzen, damit der Fokusring
            // die Taste so umrahmt, wie man sie sieht
            style={{
              left: black ? x : x + 1,
              width: black ? w : w - 2,
              top: black ? 0 : keyH * 0.62,
              height: black ? keyH * 0.62 : keyH * 0.38,
              borderRadius: `0 0 ${g.radius}px ${g.radius}px`,
            }}
          />
        )
      })}
    </keyParts.Root>
  )
}
