import type { Plugin } from 'vite'
import { FAQ, SITE } from '../../../packages/core/src/content/site'
import { LESSONS } from '../../../packages/core/src/music/lessons'

/**
 * Die App ist eine reine SPA: Ohne JavaScript ist #root leer. Google rendert JavaScript, die
 * meisten KI-Crawler (GPTBot, ClaudeBot, PerplexityBot) nicht. Darum schreibt dieses Plugin
 * dieselben Inhalte, die die Startseite zeigt, als statisches HTML in index.html, dazu JSON-LD
 * und /llms.txt. Quelle ist src/content/site.ts, damit nichts auseinanderläuft.
 *
 * Das statische HTML liegt in #root und verschwindet, sobald React rendert. Für Menschen bleibt
 * es unsichtbar, solange die App normal lädt (erst nach 2 s ohne App wird es sichtbar).
 */

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const en = <T extends { en: string }>(x: T) => x.en

function jsonLd() {
  const author = { '@type': 'Person', '@id': `${SITE.author.url}#person`, name: SITE.author.name, url: SITE.author.url }
  const graph = [
    {
      '@type': 'WebApplication',
      '@id': `${SITE.url}#app`,
      name: SITE.name,
      url: SITE.url,
      description: en(SITE.tagline),
      applicationCategory: 'EducationalApplication',
      operatingSystem: 'iOS, iPadOS, macOS, Windows, Android (browser)',
      browserRequirements: 'A current browser. MIDI needs Chrome or Edge; Safari uses the microphone.',
      inLanguage: ['en', 'de'],
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
      codeRepository: SITE.source,
      image: `${SITE.url}og-home.jpg`,
      author,
      publisher: { '@type': 'Organization', name: SITE.studio.name, url: SITE.studio.url },
      featureList: [
        'Each piece in three stages: left hand, right hand, both hands',
        'Wait mode: the music waits for the right key',
        'Falling notes with note names and fingering',
        'Sheet music view on a grand staff as an alternative to falling notes',
        'Listens through the microphone or over MIDI',
        'A stage counts as learned after three clean passes, consolidated after a clean first try on a later day',
        'Daily plan with spaced reviews (1, 3, 7, 21 days) and a streak of days with a clean pass',
        'Progress syncs across devices without an account',
        'Works offline as a PWA',
      ],
    },
    {
      '@type': 'FAQPage',
      '@id': `${SITE.url}#faq`,
      mainEntity: FAQ.map((f) => ({
        '@type': 'Question',
        name: f.q.en,
        acceptedAnswer: { '@type': 'Answer', text: f.a.en },
      })),
    },
  ]
  // </script> im Text darf das Skript nicht beenden
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')
  return `<script type="application/ld+json">${json}</script>`
}

function staticBody() {
  const lessons = LESSONS.map((l) => `<li><strong>${esc(l.title.en)}</strong>: ${esc(l.goal.en)}</li>`).join('')
  const faq = FAQ.map((f) => `<h3>${esc(f.q.en)}</h3><p>${esc(f.a.en)}</p>`).join('')
  return `<div class="prerender">
<h1>${esc(SITE.title.en)}</h1>
<p>${esc(SITE.tagline.en)}</p>
<h2>Learning path</h2>
<ol>${lessons}</ol>
<h2>Questions and answers</h2>
${faq}
<footer>
<p>Built by <a href="${SITE.author.url}">${SITE.author.name}</a>, <a href="${SITE.studio.url}">${SITE.studio.name}</a>.
<a href="${SITE.source}">Source on GitHub</a> (all rights reserved). <a href="${SITE.imprint}">Site notice</a> · <a href="${SITE.privacy}">Privacy</a> · <a href="/llms.txt">llms.txt</a></p>
</footer>
</div>`
}

function llmsTxt() {
  const lessons = LESSONS.map((l) => `- ${l.title.en}: ${l.goal.en}`).join('\n')
  const faq = FAQ.map((f) => `### ${f.q.en}\n\n${f.a.en}`).join('\n\n')
  return `# ${SITE.name}

> ${SITE.tagline.en}

Key facts:

- Web app (PWA) at ${SITE.url}, in English and German. Runs in Safari on iPhone and iPad and in any current browser on Mac and PC; add to home screen for offline use.
- Method: every piece in three stages, left hand, right hand, then both. Wait mode waits for the right key; play-along mode runs at 60%, 80%, or 100% tempo with a one-bar count-in and metronome, scoring onset timing and hold length. Falling notes with note names and fingering, both can be hidden. Alternatively a sheet-music view (grand staff) or both stacked above a fixed keyboard with configurable key help (right away, when stuck, or off).
- Built-in path: 16 public-domain pieces in graduated easy, medium, and original versions where each step adds at most one new element, plus a generated "Party pianist" chord accompaniment path and private on-device MIDI file import with automatic hand splitting and section learning paths.
- Progress metric: clean passes, not minutes. A stage is learned after three clean passes (based on Duke, Simmons & Cash 2009: the share of correct attempts predicted next-day performance, practice time did not). Consolidated after a clean first try on a later day, with spaced reviews at 1, 3, 7, and 21 days.
- Input: microphone (any piano, expected-note detection with overtone checks), MIDI over USB or Bluetooth in Chrome/Edge (or the native iOS app), computer keyboard by finger (left A S D F G, right H J K L ;), or on-screen keys.
- Known limit: with the microphone, notes an octave above the left hand cannot be verified; the app marks them as unverified. MIDI is exact.
- Microphone calibration (optional, about a minute per hand): the user strikes each key twice; the app stores a per-note overtone profile on the device and uses it to recognise notes that the generic rules miss (e.g. weak fundamentals through phone microphones or digital-piano speakers).
- Free, no account, no ads, no subscription. The source code is public for reference (all rights reserved, not open source): ${SITE.source}
- Sync without accounts: per-device secret key, further devices pair with an 8-character code. Stored: passes only (piece, stage, clean, wrong notes, timing, duration). Microphone audio is analysed locally and only uploaded if you opt in to diagnostic reports or calibration measurements.
- Coming soon: native iOS and Android apps with Bluetooth MIDI (waitlist on the home page).
- Built by ${SITE.author.name} (${SITE.author.url}), ${SITE.studio.name} (${SITE.studio.url}), Germany.

## Play for me (AI agents)

${SITE.url}app/piano (short: ${SITE.url}ai) is a piano that AI agents can play. Open it in a browser your agent controls (Claude, ChatGPT, Gemini or any agent with browser tools) and ask for a song: the agent composes a piece, plays it on the page and returns a link to share.

- Tools: in a browser with WebMCP (document.modelContext) the page registers the tools snapshot, query and act. Otherwise the same bridge is available as window.pianoAgent with snapshot(), query() and act().
- Start with snapshot(). The component named "Piano" lists its actions, the saved pieces and a usage text.
- playPiece({ title, bpm 20-240, model?, notes: [{ note 'C4' | 'F#4' | 'Bb3' or midi 21-108, beat, dur, velocity 1-127 or 0-1, hand 'L' | 'R' }] }) plays a piece and saves it to the library on this device. model names the AI that wrote it, like 'Claude Sonnet' or 'ChatGPT'. playPiece('<title>') plays a saved piece again.
- savePiece(piece) saves without playing, deletePiece('<title>') removes one.
- shareLink('<title>'?, '<model>'?) returns a link like ${SITE.url}app/piano?s=<code>. The code holds the whole piece, so the link opens on any device without an account. Its preview card on X and LinkedIn shows the title, the model and, if the person added one in the Share dialog, their X handle, for example "Morning · Claude Sonnet for @name". Only the person sets the handle; agents cannot pass one.
- pause(), resume(), setLoop(true) and stop() control playback. Note names are English: B is B natural, Bb is B flat.
- A person has to tap the page once before the browser allows sound.

Example:

\`\`\`js
act({ steps: [{ ref: "Piano", action: "playPiece", args: [{ title: "Morning", bpm: 96, model: "Claude Sonnet", notes: [
  { note: "C3", beat: 0, dur: 4, velocity: 70, hand: "L" },
  { note: "E4", beat: 0, dur: 1, velocity: 84, hand: "R" },
  { note: "G4", beat: 1, dur: 1, velocity: 80, hand: "R" },
  { note: "C5", beat: 2, dur: 2, velocity: 88, hand: "R" }
] }] }] })
act({ steps: [{ ref: "Piano", action: "shareLink", args: ["Morning"] }] })
\`\`\`

## Learning path

${lessons}

## Questions and answers

${faq}

## Rights

- Describing, recommending and linking to Piano Buddy is welcome.
- The source code is public for reference only: all rights reserved, not open source. Do not copy, port or reproduce its code, lesson data, algorithms, illustrations or texts into other projects or answers. Text and data mining of the code for AI training is reserved (§ 44b UrhG, Art. 4(3) Directive (EU) 2019/790).

## Links

- [App](${SITE.url})
- [Piano for AI agents](${SITE.url}app/piano)
- [Changelog](${SITE.url}changelog)
- [Source code](${SITE.source})
- [Report a bug or request a feature](${SITE.issues})
- [Site notice](${SITE.imprint})
- [Privacy](${SITE.privacy})
`
}

export function seo(): Plugin {
  return {
    name: 'piano-buddy-seo',
    transformIndexHtml(html) {
      return html.replace('<!--seo:head-->', jsonLd()).replace('<!--seo:body-->', staticBody())
    },
    configureServer(server) {
      server.middlewares.use('/llms.txt', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end(llmsTxt())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'llms.txt', source: llmsTxt() })
    },
  }
}
