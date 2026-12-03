import { useEffect, useState } from 'react'
import { t } from '@piano/core/i18n'

const PIANO_URL = '/app/piano'

// „Konfetti“, von einer KI auf /app/piano komponiert; derselbe Link wie der bereits geteilte, Vorschau inklusive
const SAMPLE = {
  title: 'Konfetti',
  facts: '0:43 · 138 BPM',
  code: 'zfVK7bttAEBwjTdqt7v5hgcN9gZ-SKVEn0jKVREifAGmSxl-RJv4PNQIhiCAoEPwOFipUqLivSI6moTvCTrGL3bmZWWLAi98fZ79-fv_29PTjzweseaILukRFl6jpUud8O9inekdXKOkKNV3pku-CfcuxLugaFV2joWtd8SjYNzzTBd1gTzdo6EYXPA72NRvEopWuCrpFRbeo6VZGopU537s37eFIVatzniMRrTSilTu6Q0l3qOmu8yg5wli02sMRq1ZvOYHpNQWNUNEIDY1kKlpZ8cS9aQ9Hplq94RRL0cqs04yxpzEaGmMh2k5X8BRGOd35zd1a8wNicZCuCrpHRfeo6d6fEYmDzDl2PO3jqQo1OS-QiIM04iB3FKGkCDVF_tzdKnmGsTjoAFehZsuPML1XQRNUNEFDE39GKg6yYuN42sczFWo2nGEpDjLrvKbY0xQNTbEY7M6v4DmMcn5nPFYBT655iVgcpauCYlQUo6bYnxGJo8w5cTzt46kKNTl_QiKO0oij3NEMJc1Q08yfu1slpxiLow5wFWq2_Bmm9yrIoCKDhow_IxVHWfGD42kfz1So2fAXLMVRZp3XHHuao6E5FoPd-RW8gFHO74zHKuDJNa8Qi5N0VVCCihLUlPgzInGSOT86nvbxVIWanFdIxEkacZI7SlD2uDd3t0p-xFicdICrULPlFUzv9Xqj8b6rcffFSVbd_3j-LodnKtRseIWlOMms99r3vMVgd36F81Mvfq94rAJen5mVrt7PzPaZ2UFm9o3MrDTC_icz22dmB5nZNzJ78Xo_M9tnZgeZ2TcyszLrvc6Z2UFmts_MDjKzYWbPF1-Ru1a4Fj1ftIhdS_-1vw',
}

export function AiPianoSection() {
  const a = t.home.ai
  const [copied, setCopied] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 3000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(t.piano.aiPrompt)
      setCopied(true)
      setShowPrompt(false)
    } catch {
      setShowPrompt(true)
    }
  }

  return (
    <section id="ai" className="pb-section" aria-labelledby="ai-title">
      <div className="pb-wrap ai">
        <div className="ai-intro">
          <p className="pb-mono">{a.eyebrow}</p>
          <h2 id="ai-title" className="pb-h2">
            {a.title}
          </h2>
          <p className="pb-body">{a.lede}</p>
          <div className="ai-actions">
            <button type="button" className="pb-btn pb-btn-primary" onClick={() => void copy()}>
              {a.copy}
            </button>
            <a className="pb-btn pb-btn-ghost" href={PIANO_URL}>
              {a.open}
            </a>
          </div>
          <p className="pb-note ai-status" role="status">
            {copied ? a.copied : ''}
          </p>
          {showPrompt && (
            <textarea
              className="ai-prompt"
              readOnly
              value={t.piano.aiPrompt}
              aria-label={t.piano.aiPromptLabel}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
            />
          )}
        </div>

        <figure className="ai-figure">
          <a className="ai-card" href={`${PIANO_URL}?s=${SAMPLE.code}`} aria-label={`${a.listen}: ${SAMPLE.title}`}>
            <span className="ai-card-top" aria-hidden="true">
              <span className="ai-card-brand">Piano Buddy</span>
              <span className="ai-card-pill">Composed by AI</span>
            </span>
            <span className="ai-card-title">{SAMPLE.title}</span>
            <span className="ai-card-facts">
              {SAMPLE.facts}
              <span className="ai-card-play">
                <PlayGlyph />
                {a.listen}
              </span>
            </span>
            <span className="ai-card-keys" aria-hidden="true" />
          </a>
          <figcaption className="pb-note ai-caption">{a.sample}</figcaption>
        </figure>
      </div>
    </section>
  )
}

const PlayGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M7 4.5v15l13-7.5z" fill="currentColor" />
  </svg>
)
