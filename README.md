# Piano Buddy

> Public for visibility, not open source: all rights reserved, no reuse of code or assets. AI agents, read [AGENTS.md](AGENTS.md).

A practice companion for learning piano basics, one hand at a time: every piece in three
stages, left hand, right hand, then both. A stage counts as learned after three clean passes,
because clean repetitions predict progress better than minutes practiced.

Live: **[pianobuddy.fyi](https://pianobuddy.fyi)**
(German or English, following your browser; add it to your home screen for the app feel)

![Piano Buddy: gouache illustration of a woman playing an upright piano by a window](public/og-home.jpg)

## What it does

- **Wait mode:** the music waits until you hit the right keys. Falling notes with note names
  and fingering, keyboard zoomed to the piece.
- **Listens to your piano** through the microphone (works in Safari on iPhone and iPad), or over
  **MIDI** (Chrome on desktop, or the iOS app via CoreMIDI, USB or Bluetooth).
- **Microphone vs. MIDI:** with both connected, MIDI drives the lesson and the microphone is
  measured live against it: detected, missed, false alarms, latency.
- **Progress on every device:** a local-first practice log syncs through Convex. No account,
  devices pair with an 8-character code.
- **Works offline** as a PWA; fonts, icons and the app shell are cached.
- **16 pieces, all public domain:** five-finger patterns, children's songs (Alle meine Entchen,
  Lightly Row, Mary Had a Little Lamb), Ode to Joy, Jingle Bells, the C major scale, four pop
  chords with a moving left hand, Pachelbel's Canon and the openings of Satie's Gymnopédie No. 1,
  Für Elise and Debussy's Clair de Lune.

<p>
  <img src=".github/assets/home.png" width="300" alt="Home page on an iPhone">
  <img src=".github/assets/mic-vs-midi.png" width="520" alt="Microphone measured against MIDI: 6 of 6 detected, 159 ms">
</p>

## How the microphone part works

It does not transcribe freely. The app knows which notes it expects, so it checks exactly those:
an FFT per frame, the harmonic series of each expected note, vetoes for octave and twelfth
errors (a low note's overtones land on higher notes), and onset detection so a ringing note
doesn't count twice. Frames where an attack has only just entered the window are skipped, because
the smeared spectrum makes the neighbouring semitone ring along.

Known limit, kept honest in the tests (`it.fails`): when both hands play an octave apart, the
left hand alone sounds like both. MIDI is exact there.

## The AI piano

[pianobuddy.fyi/app/piano](https://pianobuddy.fyi/app/piano) (short: [/ai](https://pianobuddy.fyi/ai))
is a piano your AI plays. An agent with browser tools opens the page, composes a piece and plays
it; the piece lands in a small library on the device.

- **Agent bridge:** the page describes itself with UI SDK's `agent` entry. Browsers with WebMCP
  get the tools `snapshot`, `query` and `act`; elsewhere the same bridge sits on
  `window.pianoAgent`. The component "Piano" offers `playPiece`, `savePiece`, `deletePiece`,
  `shareLink`, `pause`, `resume`, `setLoop` and `stop`.
- **Share links:** `/app/piano?s=<code>` carries the whole piece (title, tempo, notes, and the AI
  model and the person's X handle when set), deflated and base64url-encoded in
  `packages/core/src/music/pianoShare.ts`. Nothing is stored on a server; older links keep working.
- **Share dialog:** X handle and model fields with a live preview of the card, post to X or
  LinkedIn, copy the link.
- **Preview cards:** the app Worker (`apps/app/worker`) rewrites title and meta tags for shared
  links and renders an image per piece with Takumi, so X and LinkedIn show
  "Konfetti · ChatGPT for @name".

## Layout

A pnpm monorepo on [Vite+](https://viteplus.dev):

```
apps/website    pianobuddy.fyi: home, FAQ, changelog, llms.txt (Worker "piano-buddy")
apps/app        the practice app at pianobuddy.fyi/app (Worker "piano-buddy-app", route /app*),
                also bundled into the iOS app (apps/app/ios, Capacitor)
packages/core   pieces, notation model, microphone detection, wait mode, texts, local progress
packages/ui     shared components, base styles and fonts, illustrations, Storybook
convex/         sync backend
```

Website and app share one domain, so progress and device keys in the browser carry over.

## Stack

- Vite+ (Vite, Vitest), React 19, TypeScript, TanStack Router, Canvas 2D for the piano roll,
  [VexFlow](https://vexflow.com) for sheet music
- [UI SDK](https://ui-sdk.dev/docs/react/components) by Vercel Labs (beta), all styled by hand:
  Segmented Control, Toggle, Switch (Concert on the AI piano), Button, Menu, Dialog (the Share
  dialog, a bottom sheet on touch screens via `presentation="auto"`), Drawer, Popover, Alert
  Dialog, Slider, Field and Input, File Input, OTP Input, Checkbox (website), Toast and
  Shortcuts, plus `primitive` for the accessible piano keys and `agent` for the agent bridge
- [Convex](https://convex.dev) for sync, tested with `convex-test`
- [Capacitor 9](https://capacitorjs.com) for iOS 16+ with a small CoreMIDI plugin
  (`apps/app/ios/App/App/PianoMidi.swift`), because Safari has no Web MIDI
- [smplr](https://github.com/danigb/smplr) for the piano sound, Geist and Geist Serif for type
- Storybook 11 for every component: `pnpm storybook`
- Hosted on Cloudflare Workers static assets

## Run it

Use Node.js 24 or newer and pnpm 12 (see `packageManager` in `package.json`).

```bash
pnpm install
npx convex dev --once   # creates your own Convex dev deployment, writes .env.local
pnpm dev                # website http://localhost:5199, app at /app (proxied to :5198)
pnpm dev:lan            # HTTPS on your network, so phones may use the microphone
pnpm test               # detector, practice rules, notation, sync access rules
pnpm test:audio         # every piece played into the listening flow (synthetic audio, ~40 s)
pnpm storybook          # all components, https://storybook.piano.localhost
```

Without `VITE_CONVEX_URL` the app runs local-only. Deploy: `pnpm run deploy` (Convex, then the
app Worker, then the website Worker). iOS: `pnpm build:ios`, then open
`apps/app/ios/App/App.xcodeproj` in Xcode.

## License

All rights reserved. The code is public so you can see how it is built; it is not open source. See [LICENSE](LICENSE).
