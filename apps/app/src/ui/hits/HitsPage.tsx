import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useConvex, useQuery } from 'convex/react'
import { Button } from '@ui-sdk/react/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip'
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs'
import { t } from '@piano/core/i18n'
import { monthKey } from '@piano/core/music/hits'
import { AppBar } from '@piano/ui/shared/AppBar'
import { BackIcon } from '@piano/ui/shared/icons'
import { toast } from '@piano/ui/shared/Toaster'
import { usePrefersLight } from '@piano/ui/shared/usePrefersLight'
import { useThemeColor } from '@piano/ui/shared/useThemeColor'
import { api } from '../../../../../convex/_generated/api'
import { PlayIcon } from '../piano/pianoIcons'
import { failureText, myDevice, vote } from './hitsApi'
import { usePreviewPlayer } from './usePreviewPlayer'
import '../../styles/piano.css'
import '../../styles/hits.css'

type Entry = {
  entry: string
  id: string
  title: string
  seconds: number
  bpm: number
  model?: string
  handle?: string
  votes: number
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** X-Profil: Bild über unavatar, ohne X-API. Kein Häkchen, kein „verifiziert“. */
export function HandleLink({ handle }: { handle: string }) {
  return (
    <a className="hits-handle" href={`https://x.com/${handle}`} target="_blank" rel="nofollow ugc noopener noreferrer">
      <img className="hits-avatar" src={`https://unavatar.io/x/${handle}`} alt="" width={18} height={18} loading="lazy" />@{handle}
    </a>
  )
}

function EntryRow({
  entry,
  rank,
  open,
  voted,
  playing,
  progress,
  target,
  onPlay,
  onVote,
}: {
  entry: Entry
  target: boolean
  rank: number
  open: boolean
  voted: boolean
  playing: boolean
  progress: number
  onPlay: () => void
  onVote: () => void
}) {
  return (
    <li id={`hit-${entry.id}`} className={`hits-row${playing ? ' is-playing' : ''}${target ? ' is-target' : ''}`}>
      <span className="hits-rank" aria-hidden="true">
        {rank}
      </span>
      <div className="hits-text">
        <Link to="/s/$id" params={{ id: entry.id }} className="hits-title" aria-label={t.hits.open(entry.title)}>
          {entry.title}
        </Link>
        <span className="hits-meta">
          <span className="hits-model">{entry.model ?? t.hits.unknownModel}</span>
          {entry.handle && <HandleLink handle={entry.handle} />}
          <span className="hits-time">{clock(entry.seconds)}</span>
        </span>
        {playing && (
          <span className="hits-progress" aria-hidden="true">
            <span style={{ transform: `scaleX(${progress})` }} />
          </span>
        )}
      </div>
      <Button className="piano-icon-btn" aria-label={playing ? t.hits.stop(entry.title) : t.hits.play(entry.title)} onClick={onPlay}>
        {playing ? <StopIcon /> : <PlayIcon />}
      </Button>
      {/* +1 links (Aktion), Zahl rechts (alle +1 bisher). Gegeben: Häkchen statt +1. Tooltip erklärt beides. */}
      <Tooltip delay={300} closeOnPress={false}>
        <TooltipTrigger
          className={`hits-vote${voted ? ' is-voted' : ''}`}
          aria-label={voted ? t.hits.votedLabel(entry.title) : t.hits.voteLabel(entry.title)}
          aria-pressed={voted}
          disabled={!open}
          onClick={() => {
            if (!voted) onVote()
          }}
        >
          <span className="hits-vote-mark" aria-hidden="true">
            {voted ? <CheckIcon /> : '+1'}
          </span>
          <span className="hits-count">{entry.votes}</span>
        </TooltipTrigger>
        <TooltipContent className="hits-tip" side="top" sideOffset={6}>
          {!open ? t.hits.closedHint(entry.votes) : voted ? t.hits.votedHint(entry.votes) : t.hits.voteHint(entry.votes)}
        </TooltipContent>
      </Tooltip>
    </li>
  )
}

export function HitsPage({ month: asked }: { month?: string }) {
  const paper = usePrefersLight()
  useThemeColor(paper ? '#f6eedf' : '#241a17')
  const current = monthKey()
  const month = asked ?? current
  const open = month === current
  const convex = useConvex()
  const board = useQuery(api.hits.board, { month })
  const models = useQuery(api.hits.models, { month })
  const months = useQuery(api.hits.months, {})
  const [device, setDevice] = useState<string>()
  const voted = useQuery(api.hits.voted, device ? { month, device } : 'skip')
  const [mine, setMine] = useState<Set<string>>(() => new Set())
  const player = usePreviewPlayer()
  const codes = useRef(new Map<string, string>())
  // Jeder Klick zieht eine Nummer: Ein Stück, das noch lädt, spielt nicht mehr, wenn inzwischen ein anderes dran ist
  const ticket = useRef(0)
  // Aus der Stückliste (#hit-<id>): Eintrag zeigen, sobald die Liste da ist
  const [target] = useState(() => /^#hit-([a-z2-9]{6})$/.exec(window.location.hash)?.[1])
  const loaded = board !== undefined
  // Antwortet Convex nicht, steht da nicht ewig „Lädt …“
  const [stalled, setStalled] = useState(false)
  useEffect(() => {
    if (loaded) return
    const timer = window.setTimeout(() => setStalled(true), 8000)
    return () => window.clearTimeout(timer)
  }, [loaded])
  useEffect(() => {
    if (loaded && target) document.getElementById(`hit-${target}`)?.scrollIntoView({ block: 'center' })
  }, [loaded, target])

  useEffect(() => {
    void myDevice().then(setDevice)
    return () => {
      ticket.current += 1
    }
  }, [])

  const play = async (e: Entry) => {
    const mine = ++ticket.current
    if (player.current === e.id) return player.stop()
    let code = codes.current.get(e.id)
    if (!code) {
      const piece = await convex.query(api.hits.piece, { id: e.id }).catch(() => null)
      if (mine !== ticket.current) return
      if (!piece) return toast(t.hits.notFound, { type: 'error' })
      code = piece.code
      codes.current.set(e.id, code)
    }
    void player.play(e.id, code)
  }

  const plusOne = async (e: Entry) => {
    setMine((s) => new Set(s).add(e.entry))
    const r = await vote(e.entry)
    if (!r.ok) {
      setMine((s) => {
        const next = new Set(s)
        next.delete(e.entry)
        return next
      })
      toast(failureText(r.reason), { type: 'error' })
    }
  }

  const votedSet = new Set([...(voted ?? []), ...mine])
  const past = (months ?? []).filter((m) => m.month !== current)

  return (
    <div className={`piano-page hits-page${paper ? ' paper' : ''}`}>
      <AppBar
        left={
          <Link to="/piano" className="icon-button" aria-label={t.hits.back}>
            <BackIcon />
          </Link>
        }
        title={<span className="appbar-text">{t.hits.title}</span>}
      />
      <main className="hits-stage">
        <header className="hits-head">
          <span className="piano-badge">{open ? t.hits.title : t.hits.closed}</span>
          <h2 className="piano-title">{t.hits.month(month)}</h2>
          {open && <p className="hits-intro">{t.hits.intro}</p>}
          <p className="hits-rules">{t.hits.rules}</p>
        </header>

        <Tabs className="hits-tabs" defaultValue="month">
          <TabsList className="hits-tablist" aria-label={t.hits.title}>
            <TabsTab className="hits-tab" value="month">
              {open ? t.hits.thisMonth : t.hits.month(month)}
            </TabsTab>
            <TabsTab className="hits-tab" value="models">
              {t.hits.byModel}
            </TabsTab>
            <TabsIndicator className="hits-indicator" />
          </TabsList>

          <TabsPanel className="hits-panel" value="month">
            {board === undefined ? (
              <p className="hits-empty">{stalled ? t.hits.offline : t.hits.loading}</p>
            ) : board.length === 0 ? (
              <p className="hits-empty">{open ? t.hits.empty : t.hits.emptyArchive}</p>
            ) : (
              <ol className="hits-list">
                {board.map((e, i) => (
                  <EntryRow
                    key={e.entry}
                    entry={e}
                    rank={i + 1}
                    target={target === e.id}
                    open={open}
                    voted={votedSet.has(e.entry)}
                    playing={player.current === e.id}
                    progress={player.progress}
                    onPlay={() => void play(e)}
                    onVote={() => void plusOne(e)}
                  />
                ))}
              </ol>
            )}
          </TabsPanel>

          <TabsPanel className="hits-panel" value="models">
            {models === undefined ? (
              <p className="hits-empty">{stalled ? t.hits.offline : t.hits.loading}</p>
            ) : models.length === 0 ? (
              <p className="hits-empty">{open ? t.hits.empty : t.hits.emptyArchive}</p>
            ) : (
              <ol className="hits-list">
                {models.map((m, i) => (
                  <li key={m.model ?? ''} className="hits-row hits-model-row">
                    <span className="hits-rank" aria-hidden="true">
                      {i + 1}
                    </span>
                    <div className="hits-text">
                      <span className="hits-title">{m.model ?? t.hits.unknownModel}</span>
                      <span className="hits-meta">{t.hits.entries(m.entries)}</span>
                    </div>
                    <span className="hits-total">{t.hits.votes(m.votes)}</span>
                  </li>
                ))}
              </ol>
            )}
          </TabsPanel>
        </Tabs>

        <Link to="/piano" className="piano-btn piano-btn-primary hits-cta">
          {t.hits.toPiano}
        </Link>

        {(past.length > 0 || !open) && (
          <nav className="hits-archive" aria-label={t.hits.archive}>
            <h3 className="piano-library-title">{t.hits.archive}</h3>
            <ul>
              {!open && (
                <li>
                  <Link to="/piano/hits">{t.hits.thisMonth}</Link>
                </li>
              )}
              {past.map((m) => (
                <li key={m.month}>
                  <Link to="/piano/hits" search={{ m: m.month }} aria-current={m.month === month ? 'page' : undefined}>
                    {t.hits.month(m.month)}
                  </Link>
                  <span>{t.hits.entries(m.entries)}</span>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </main>
    </div>
  )
}
