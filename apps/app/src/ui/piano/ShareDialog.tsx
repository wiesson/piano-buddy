import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@ui-sdk/react/dialog'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { t } from '@piano/core/i18n'
import { FIELD_CHARS, cleanField, encodePiece, encodePieceRaw, parseHandle } from '@piano/core/music/pianoShare'
import { CloseIcon } from '@piano/ui/shared/icons'
import { hitsAvailable, shareShort } from '../hits/hitsApi'
import { CheckIcon, LinkIcon, LinkedInIcon, ShareIcon, XLogoIcon } from './pianoIcons'
import { isOwnPiece, type LibraryPiece } from './pieces'

/** Was mit dem Eintrag im Song des Monats passiert ist, nachdem ein eigenes Stück geteilt wurde. */
export type EntryState = 'entered' | 'rate' | 'duplicate' | 'failed'

/** Nur Felder, die im Dialog bearbeitet wurden, so wie eingegeben; die anderen fehlen. */
export type ShareFields = { handle?: string; model?: string }

// Der Code steht in der Abfrage, nicht im Anker: So liest der Worker ihn und baut die Vorschau für X und LinkedIn.
// In der iOS-App (capacitor://) zeigen Links auf die Website.
export function shareUrl(code: string): string {
  const origin = window.location.protocol.startsWith('http') ? window.location.origin : 'https://pianobuddy.fyi'
  return `${origin}/app/piano?s=${code}`
}

function canShareNatively(): boolean {
  return typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches
}

function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms)
    return () => window.clearTimeout(timer)
  }, [value, ms])
  return settled
}

// Der rohe Link gilt sofort, der komprimierte nach einer Tipp-Pause, der Kurzlink (/app/s/<id>) sobald der Server ihn hat.
function useShareUrl(piece: LibraryPiece, model: string | undefined, handle: string | undefined): string {
  const shared = useMemo(
    () => ({ title: piece.title, bpm: piece.bpm, notes: piece.notes, model, handle }),
    [piece.title, piece.bpm, piece.notes, model, handle],
  )
  const [url, setUrl] = useState(() => shareUrl(encodePieceRaw(shared)))
  useEffect(() => {
    let cancelled = false
    setUrl(shareUrl(encodePieceRaw(shared)))
    let short = false
    const timer = window.setTimeout(() => {
      encodePiece(shared).then(
        (code) => {
          if (!cancelled && !short) setUrl(shareUrl(code))
        },
        () => {},
      )
    }, 150)
    // Erst nach einer längeren Pause: Sonst speicherte jeder Tastendruck im Handle ein eigenes Stück
    const shortTimer = hitsAvailable()
      ? window.setTimeout(() => {
          void shareShort(encodePieceRaw(shared)).then((link) => {
            if (cancelled || !link) return
            short = true
            setUrl(link)
          })
        }, 700)
      : 0
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.clearTimeout(shortTimer)
    }
  }, [shared])
  return url
}

function entryText(entry: EntryState | undefined): string {
  switch (entry) {
    case 'entered':
      return t.hits.entered
    case 'rate':
      return t.hits.enterRate
    case 'duplicate':
      return t.hits.duplicate
    case 'failed':
      return t.hits.offline
    default:
      return ''
  }
}

const JOIN_KEY = 'piano.hits.join'

/** Mitmachen ist an, bis jemand es ausschaltet; der Browser merkt es sich. */
function readJoin(): boolean {
  try {
    return localStorage.getItem(JOIN_KEY) !== '0'
  } catch {
    return true
  }
}

function writeJoin(on: boolean) {
  try {
    localStorage.setItem(JOIN_KEY, on ? '1' : '0')
  } catch {
    // privater Modus: gilt bis zum Neuladen
  }
}

function ShareForm({
  piece,
  handle: ownHandle,
  latest,
  onCommit,
  onEnter,
}: {
  piece: LibraryPiece
  handle: string
  latest: RefObject<ShareFields | null>
  onCommit: (piece: LibraryPiece, fields: ShareFields) => void
  onEnter?: (piece: LibraryPiece, fields: ShareFields) => Promise<EntryState | undefined>
}) {
  const [handleInput, setHandleInput] = useState(() => {
    const start = piece.imported ? piece.handle : ownHandle
    return start ? `@${start}` : ''
  })
  const [model, setModel] = useState(() => piece.model ?? '')
  const [touched, setTouched] = useState({ handle: false, model: false })
  const [copied, setCopied] = useState(false)
  const [showLink, setShowLink] = useState(false)
  const [native] = useState(canShareNatively)
  const fields: ShareFields = { ...(touched.handle ? { handle: handleInput } : {}), ...(touched.model ? { model } : {}) }
  latest.current = fields

  const cleanModel = cleanField(model) || undefined
  const handle = parseHandle(handleInput) || undefined
  const notAHandle = handleInput.trim() !== '' && !handle
  // Der Avatar lädt erst, wenn das Tippen ruht: nicht für jeden halben Handle ein Bild
  const avatar = useSettled(handle, 400)
  const url = useShareUrl(piece, cleanModel, handle)
  const text = t.piano.shareText(piece.title, cleanModel)
  const commit = () => onCommit(piece, fields)
  // Eigene Stücke: Mit dem Schalter an kommt das Stück beim Teilen in den Song des Monats. Eingebaute und fremde bekommen nur den Link.
  const canEnter = onEnter !== undefined && hitsAvailable() && isOwnPiece(piece)
  const [join, setJoin] = useState(readJoin)
  const [entry, setEntry] = useState<EntryState>()
  const share = () => {
    commit()
    if (canEnter && join) void onEnter(piece, fields).then((state) => state && setEntry(state))
  }

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    share()
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setShowLink(false)
    } catch {
      setShowLink(true)
    }
  }

  const more = async () => {
    share()
    try {
      await navigator.share({ title: piece.title, text, url })
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setShowLink(true)
    }
  }

  return (
    <>
      <div className="piano-share-head">
        <DialogTitle className="piano-share-heading">{t.piano.shareHeading}</DialogTitle>
        <DialogClose className="piano-icon-btn piano-share-close" aria-label={t.piano.close}>
          <CloseIcon />
        </DialogClose>
      </div>

      <div className="piano-share-card">
        <div className="piano-share-card-top">
          <span className="piano-share-card-brand">Piano Buddy</span>
          <span className="piano-share-card-pill">Composed by {cleanModel ?? 'AI'}</span>
        </div>
        <span className="piano-share-card-title">{piece.title}</span>
        <span className="piano-share-card-for">
          {handle && avatar === handle && (
            <img
              className="piano-share-card-avatar"
              src={`https://unavatar.io/x/${handle}`}
              alt=""
              width={18}
              height={18}
              referrerPolicy="no-referrer"
            />
          )}
          {handle ? `for @${handle}` : '\u00a0'}
        </span>
        <span className="piano-share-card-keys" aria-hidden="true" />
      </div>
      <DialogDescription className="piano-share-caption">{t.piano.sharePreview}</DialogDescription>

      <div className="piano-share-fields">
        <Field className="piano-share-field">
          <FieldLabel className="piano-share-label">{t.piano.handleLabel}</FieldLabel>
          <Input
            className="piano-share-input"
            value={handleInput}
            onValueChange={(value) => {
              setHandleInput(value)
              setTouched((prev) => (prev.handle ? prev : { ...prev, handle: true }))
            }}
            placeholder={t.piano.handlePlaceholder}
            maxLength={60}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="done"
          />
          {notAHandle && <FieldDescription className="piano-share-hint">{t.piano.handleHint}</FieldDescription>}
        </Field>
        <Field className="piano-share-field">
          <FieldLabel className="piano-share-label">{t.piano.modelLabel}</FieldLabel>
          <Input
            className="piano-share-input"
            value={model}
            onValueChange={(value) => {
              setModel(value)
              setTouched((prev) => (prev.model ? prev : { ...prev, model: true }))
            }}
            placeholder={t.piano.modelPlaceholder}
            maxLength={FIELD_CHARS}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
          />
        </Field>
      </div>

      <div className="piano-share-actions">
        <a
          className="piano-btn piano-share-btn piano-share-x"
          href={`https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={share}
        >
          <XLogoIcon />
          {t.piano.postX}
        </a>
        <a
          className="piano-btn piano-share-btn"
          href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={share}
        >
          <LinkedInIcon />
          {t.piano.postLinkedIn}
        </a>
        <Button className="piano-btn piano-share-btn" onClick={() => void copy()}>
          {copied ? <CheckIcon /> : <LinkIcon />}
          {copied ? t.piano.linkCopied : t.piano.copyLink}
        </Button>
        {native && (
          <Button className="piano-btn piano-share-btn" onClick={() => void more()}>
            <ShareIcon />
            {t.piano.shareMore}
          </Button>
        )}
      </div>
      {canEnter && (
        <label className="piano-share-join">
          <Switch
            className="piano-switch"
            checked={join}
            onCheckedChange={(on) => {
              setJoin(on)
              writeJoin(on)
            }}
          >
            <SwitchThumb className="piano-switch-thumb" />
          </Switch>
          <span>{t.hits.join}</span>
          {/* Ausschalten nimmt nichts zurück: Was schon dabei ist, bleibt dabei */}
          <span className="piano-share-entry" role="status">
            {join ? entryText(entry) : ''}
          </span>
        </label>
      )}
      {hitsAvailable() && <p className="piano-share-stored">{t.hits.stored}</p>}
      <span className="piano-share-status" role="status">
        {copied ? t.piano.linkCopied : ''}
      </span>
      {showLink && (
        <input
          className="piano-link"
          readOnly
          value={url}
          aria-label={t.piano.linkLabel(piece.title)}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
    </>
  )
}

/** `session` ändert sich bei jedem Öffnen: Die Felder starten dann frisch mit dem gespeicherten Stand. */
export function ShareDialog({
  piece,
  open,
  session,
  handle,
  finalFocus,
  onOpenChange,
  onCommit,
  onEnter,
}: {
  piece: LibraryPiece | undefined
  open: boolean
  session: number
  handle: string
  finalFocus: () => HTMLElement | null
  onOpenChange: (open: boolean) => void
  onCommit: (piece: LibraryPiece, fields: ShareFields) => void
  onEnter?: (piece: LibraryPiece, fields: ShareFields) => Promise<EntryState | undefined>
}) {
  const latest = useRef<ShareFields | null>(null)
  return (
    <Dialog
      open={open}
      presentation="auto"
      onOpenChange={(next) => {
        if (!next && piece && latest.current) onCommit(piece, latest.current)
        onOpenChange(next)
      }}
    >
      <DialogBackdrop className="piano-share-backdrop" />
      <DialogContent className="piano-share" finalFocus={finalFocus}>
        {piece && <ShareForm key={session} piece={piece} handle={handle} latest={latest} onCommit={onCommit} onEnter={onEnter} />}
      </DialogContent>
    </Dialog>
  )
}
