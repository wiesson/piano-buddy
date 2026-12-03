import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@ui-sdk/react/dialog'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import { t } from '@piano/core/i18n'
import { FIELD_CHARS, cleanField, encodePiece, encodePieceRaw } from '@piano/core/music/pianoShare'
import { CloseIcon } from '@piano/ui/shared/icons'
import { CheckIcon, LinkIcon, LinkedInIcon, ShareIcon, XLogoIcon } from './pianoIcons'
import type { LibraryPiece } from './pieces'

/** Nur Felder, die im Dialog bearbeitet wurden; die anderen fehlen. */
export type ShareFields = { name?: string; model?: string }

// Der Code steht in der Abfrage, nicht im Anker: So liest der Worker ihn und baut die Vorschau für X und LinkedIn.
// In der iOS-App (capacitor://) zeigen Links auf die Website.
export function shareUrl(code: string): string {
  const origin = window.location.protocol.startsWith('http') ? window.location.origin : 'https://pianobuddy.fyi'
  return `${origin}/app/piano?s=${code}`
}

function canShareNatively(): boolean {
  return typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches
}

// Der rohe Link gilt sofort, der kurze kommt nach einer Tipp-Pause nach.
function useShareUrl(piece: LibraryPiece, model: string | undefined, author: string | undefined): string {
  const shared = useMemo(
    () => ({ title: piece.title, bpm: piece.bpm, notes: piece.notes, model, author }),
    [piece.title, piece.bpm, piece.notes, model, author],
  )
  const [url, setUrl] = useState(() => shareUrl(encodePieceRaw(shared)))
  useEffect(() => {
    let cancelled = false
    setUrl(shareUrl(encodePieceRaw(shared)))
    const timer = window.setTimeout(() => {
      encodePiece(shared).then(
        (code) => {
          if (!cancelled) setUrl(shareUrl(code))
        },
        () => {},
      )
    }, 150)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [shared])
  return url
}

function ShareForm({
  piece,
  name,
  latest,
  onCommit,
}: {
  piece: LibraryPiece
  name: string
  latest: RefObject<ShareFields | null>
  onCommit: (piece: LibraryPiece, fields: ShareFields) => void
}) {
  const [author, setAuthor] = useState(() => (piece.imported ? (piece.author ?? '') : name))
  const [model, setModel] = useState(() => piece.model ?? '')
  const [touched, setTouched] = useState({ name: false, model: false })
  const [copied, setCopied] = useState(false)
  const [showLink, setShowLink] = useState(false)
  const [native] = useState(canShareNatively)
  const fields: ShareFields = { ...(touched.name ? { name: author } : {}), ...(touched.model ? { model } : {}) }
  latest.current = fields

  const cleanModel = cleanField(model) || undefined
  const cleanAuthor = cleanField(author) || undefined
  const url = useShareUrl(piece, cleanModel, cleanAuthor)
  const text = t.piano.shareText(piece.title, cleanModel)
  const commit = () => onCommit(piece, fields)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    commit()
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setShowLink(false)
    } catch {
      setShowLink(true)
    }
  }

  const more = async () => {
    commit()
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
        <span className="piano-share-card-for">{cleanAuthor ? `for ${cleanAuthor}` : ' '}</span>
        <span className="piano-share-card-keys" aria-hidden="true" />
      </div>
      <DialogDescription className="piano-share-caption">{t.piano.sharePreview}</DialogDescription>

      <div className="piano-share-fields">
        <Field className="piano-share-field">
          <FieldLabel className="piano-share-label">{t.piano.nameLabel}</FieldLabel>
          <Input
            className="piano-share-input"
            value={author}
            onValueChange={(value) => {
              setAuthor(value)
              setTouched((prev) => (prev.name ? prev : { ...prev, name: true }))
            }}
            placeholder={t.piano.namePlaceholder}
            maxLength={FIELD_CHARS}
            autoComplete="nickname"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="done"
          />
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
          onClick={commit}
        >
          <XLogoIcon />
          {t.piano.postX}
        </a>
        <a
          className="piano-btn piano-share-btn"
          href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={commit}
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
  name,
  finalFocus,
  onOpenChange,
  onCommit,
}: {
  piece: LibraryPiece | undefined
  open: boolean
  session: number
  name: string
  finalFocus: () => HTMLElement | null
  onOpenChange: (open: boolean) => void
  onCommit: (piece: LibraryPiece, fields: ShareFields) => void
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
        {piece && <ShareForm key={session} piece={piece} name={name} latest={latest} onCommit={onCommit} />}
      </DialogContent>
    </Dialog>
  )
}
