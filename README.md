# The Parlor

Classic card games with one look and one set of controls that work the same with touch, mouse, trackpad and keyboard. Installs as an app (PWA) and plays fully offline.

What's here now:

- **Launcher**: every game as a tile. FreeCell, Baker's Game, Klondike, Spider, Pyramid, TriPeaks and Card Toss are playable; Hearts is marked "Coming soon".
- **TriPeaks** (tap a card one rank above or below the waste card; king and ace wrap) and **Pyramid** (pairs that add up to 13; kings alone): numbered deals, undo, hints, saved game, stats. Rules in `site/js/peaks.js`; their overlapping layouts are drawn by `freeTable()` in `site/js/table.js` from the engine's free layout.
- **Card Toss** (`site/toss/`): flick ten cards into a top hat. Flick speed sets the distance, direction the aim, a curved swipe bends the flight; also by on-screen trackpad cursor and by keyboard (arrows, hold Space). The throw is plain numbers in `site/js/toss.js` (tested in Node); `site/js/toss-page.js` draws the room on canvas and places the design system's own cards in it, so theme packs dress them. Menu → Adjust the feel changes strength, gravity, spin, aim help and distance while you play (a best only counts at the shipped values) and copies them for pasting into chat.
- **Klondike** (draw one or three) and **Spider** (one, two or four suits): numbered deals (`?deal=N`, the same layout everywhere), tap the stock to draw / deal, face-down cards turn over as they're uncovered, Spider's finished runs go home by themselves, undo, hints, saved game, stats. Rules in `site/js/solitaire.js`; page in `site/js/solitaire-page.js`. No replay codes or Daily for these yet.
- **Trackpad** (Settings → Play): a pad under the table steers a cursor; tap or second-finger tap clicks, hold a second finger to drag (`site/js/trackpad.js`; Lab → Flags tunes speed and click style).
- **Mac trackpad / mouse** (on by default for mouse-type pointers; Lab → Flags → Trackpad & mouse): hover outlines what you'd pick up, a two-finger click or a Force Click (Safari) plays a card to its best spot, a two-finger swipe undoes (never Back), a pinch steps the card size.
- **Input recorder** (Lab → Flags → Input recorder): a Rec pill on every page logs pointer, wheel, pinch, Force Touch, keys and the game's moves/toasts, with the deal and moves; Mark adds a note; Copy for pasting into chat (`site/js/recorder.js`).
- **Phone on its side**: the game bar becomes a rail beside the cards (on the left with Left-handed layout) and the cards size to the screen's height as well as its width, so the whole table fits; long columns close up their fan first (`fitHeight()` in `site/js/table.js`). **Easy to read** (game menu and Settings quick switches, Settings → Look) gives the biggest card corners: rank and suit fill the top of the card (0.56 of its width; Large index is 0.4, classic 0.28), on one side only, and cards fan further apart to show them. With Trackpad on, the pad splits into one each side of the cards, both steering the same cursor: Undo and Restart on the left, Hint and Menu on the right.
- **Fill the screen** (Settings → Where you play, off by default): gaps, edges and the side rail are shares of the screen (with floors: never under 4px between columns), cards may grow past 112px on big screens, and any screen wider than 3:2 gets the side rail. `html[data-side]` (boot.js `applySide()`) is now the one switch for the side-rail layout.
- **Home you can arrange**: Edit (next to Settings) → tap a tile to show or hide it, Move up / Move down to reorder, Put back as it was to undo it all. Kept on the device (`parlor.home.v1`). Once arranged, Home is one list without section titles.
- **Appearance settings**: theme packs (Classic, Parchment, Midnight, Gilded), rank colors (a tint per rank, ace to king), table position Top / Low (cards mid-screen, bar at the bottom), game bar top / bottom, win cascade.
- **FreeCell**: classic Microsoft-numbered deals (Deal #617 is the same layout everywhere), with undo, hints, safe auto-moves, win stats, and a saved game that survives reloads.
- **Parlor Daily**: one FreeCell deal a day, the same for everyone and worked out from the date (Daily #1 = Nov 25, 2026). It has a streak, a week strip, a Stats calendar (past days can be played late: they count toward Solved but not the streak), a Solved screen with a share grid, and a text-first share sheet with an image option.
- **Replays**: every solve is saved as a short replay code. The share sheet can add a replay link and a QR code (opt-in). Opening someone's replay of a Daily you haven't solved shows only their result, face down: solve it first, or watch anyway and that day can't count toward your streak ("Watched first" in the calendar). The viewer steps, scrubs and plays the solve as played (undos and restarts included) or as the clean line, and "Play from here" turns any point into practice. Format: `site/js/replay-code.js` and the *Replay code v1* board in `design/daily/`.
- **One table on several screens**: a page of the same site can put FreeCell in a frame on a TV and on the phones around it and keep them in step; PlokminTools' Game Lobby does. Moves, undo, restarts and new deals show everywhere, and a card somebody has picked up is ringed in their colour with their name. The page around it does the talking, `site/js/shared.js` says how, and nothing of a shared game is saved or counted. A new version's offline files now always come from the network.
- **Motion**: a dragged card tilts with your sideways speed and springs into place with a little overshoot; cards that go home by themselves glide smoothly, one after another. Reduce motion turns all of it off. The numbers live in `site/js/motion.js`.
- **Highlight next cards** (Settings → Play, off by default): the lowest card of each suit that isn't home yet gets a warm gold face, buried cards included. Free help, like hints.
- **Moves and help**: the move count is every card move on the board when you win, cards that went home by themselves included. Undo, hints and *Restart* (one tap in the game bar, also first in the Menu; undoable from the toast, the clock keeps running) are free and never touch the streak. The first solve is locked in; playing a deal again is practice.

Live site, once Pages is on: **https://mikhaidn.github.io/TheParlor/**

## Turn on GitHub Pages (one time)

1. Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Push to `main` (or run the **Deploy to GitHub Pages** workflow by hand). The workflow runs `tools/build.mjs` and publishes `site/`.

The site uses only relative paths, so it works under `/TheParlor/`, at a custom domain, or on `localhost`.

## Run locally

```sh
node tools/build.mjs          # regenerate tokens.css + service-worker cache list
cd site && python3 -m http.server 8000
# open http://localhost:8000/
```

No build step or dependencies are needed to *run* it: it's plain HTML, CSS and ES modules. The build script only matters when you change files, because the service worker pre-caches an exact list.

To try install/offline on a phone you need HTTPS, so use the Pages URL (or a tunnel).

## Tests

```sh
node tools/test.mjs              # only what your changes touch (vs origin/main), see below
node tools/test.mjs --all        # everything (~75 s; the browser part is ~70 s)
node tools/test.mjs --dry-run    # print the plan and why, run nothing
```

| Suite | What it checks | Time |
| --- | --- | --- |
| `node tests/copy.test.mjs` | every word comes from `site/copy/en.json` | <0.1 s |
| `node tests/fixtures.test.mjs` | the stored solutions are complete and still win with today's engine | 0.1 s |
| `node tests/replay-code.test.mjs` | replay codes round-trip real Daily solves with undos and restarts | 0.2 s |
| `python3 tests/e2e.py [play] [pwa] [calendar] [replays]` | Playwright in Chrome: plays full games through the UI, offline, share card, Stats calendar, replays | ~70 s |

The e2e test needs Python Playwright (`pip install playwright && playwright install chromium`, or `CHROME=/path/to/chrome` for an installed Chrome). `tools/test.mjs` starts a static server on a free port for it; to run it by hand, serve the repo root (`python3 -m http.server 8765`) and set `BASE=http://localhost:8765/site/` if you use another port. With no names it runs all four functions. Screenshots go to `OUT` (default `/tmp`).

**Only what's relevant.** `node tools/test.mjs` lists the files changed against `origin/main` (commits on your branch plus staged, unstaged and untracked files; `--base <ref>` for another base, or pass file paths to ask about them) and runs the suites the `MAP` table at the top of `tools/test.mjs` names for them. The first matching rule decides for each file; a file no rule matches runs everything. Core files (`engine.js`, `table.js`, `daily.js`, `strings.js`, `store.js`, `boot.js`, `site/content/`, `site/parlor/`, `tools/test.mjs`) run everything; `site/copy/**` runs the copy test and every e2e function (e2e finds buttons by their words); `replay-code.js` runs the replay-code test and the e2e functions that win games; docs, `design/` specs and `.github/` run nothing. Any e2e run also runs the fixtures check first.

**No solver at test time.** Every deal the tests play has a stored solution in `tests/fixtures/solutions.json`, and e2e pins "today" to **2026-11-30, 3 pm America/Chicago (Daily #6)** in every browser context (the calendar test pins its own Jan 21 2027), so the date never changes what's played. Card animations run 10× faster in e2e (`PARLOR_ANIM_RATE=1` for real speed); every move still waits until nothing is moving.

- Add a deal a test needs: add it to `NEEDED` in `tests/fixtures.mjs`, run `node tools/make-fixtures.mjs`, commit the JSON.
- Move the pinned date: change `E2E_DATE` in `tests/fixtures.mjs`, run `node tools/make-fixtures.mjs`, commit. Lines that name the Daily number in e2e output change with it.
- Changed the rules engine and `tests/fixtures.test.mjs` says a solution no longer wins: `node tools/make-fixtures.mjs` re-solves those (`--force` re-solves all). Daily #6 takes about a minute to solve; the rest take seconds.
- Real Dailies: `node tools/test.mjs --daily-check [--days 2]` solves today's Daily and the next ones with the solver and plays today's real Daily end to end (e2e `play` + `replays`). It's slow and not part of the regular run; use it before launch or when the solver or deal mapping changes.

No CI workflow runs the tests (`.github/workflows/pages.yml` only builds and deploys).

## Editing the text

Every word the app shows lives in **[`site/copy/en.json`](site/copy/en.json)**, grouped by screen (`launcher`, `daily`, `calendar`, `replay`, `share`, …). `node tests/copy.test.mjs` fails if any text is added anywhere else.

- Change the words; leave `{placeholders}` as they are (`"Next deal in {time}"`).
- `one` / `other` pairs are singular and plural (`"1 day"` / `"{count} days"`).
- An empty string hides that line where the app allows it (e.g. `share.caption.short`).
- `designSystem` translates text the Parlor design system draws itself (card names, the rules sheet, settings, rule messages, the win dialog), gettext-style: `designSystem.text` maps the design system's exact English to what to show, and `designSystem.patterns` does the same for text with `{holes}` (`"{rank} of {suit}"`). Keep the keys as they are; change the values.
- `pages` holds page titles, descriptions and the 404 page; HTML gets them through `data-copy="key"` (text) and `data-copy-<attr>="key"` (attributes like `aria-label` or `content`).
- `app` is the installed app's name, description and shortcuts. `node tools/build.mjs` writes them into `manifest.webmanifest`.

Run `node tools/build.mjs` (or let the deploy do it) so the offline cache picks up the change.

## Controls

| | Touch | Mouse / trackpad | Keyboard |
| --- | --- | --- | --- |
| Move a card or run | Tap it, then tap where it goes, **or** drag | Click-click, **or** drag | Arrows to a pile, Enter, arrows to target, Enter |
| Send to foundation | Double-tap | Double-click | n/a |
| Undo / Hint | Bar buttons | Bar buttons | `U` / `H` (also Ctrl+Z) |
| Cancel selection | Tap the same pile | Click the same pile | `Esc` |

Players can switch to tap-only or drag-only input, plus left-handed layout, card size, large index, four-color deck, theme, auto-move and timer, in **Settings**.

**Backups:** Settings has two files. *Settings file* holds preferences. *Stats file* (`parlor-stats.json`) holds Daily results, streaks and per-game stats. Importing a stats file merges into what's on the device and never overwrites an existing Daily result, so it's safe to use when moving to a new phone, after the browser clears storage, or when the site moves to a new domain.

## Layout

```
site/                     ← deployed as-is
  index.html              launcher
  freecell/               FreeCell / Baker's Game table   (?deal=617, ?rules=parlor.rules.bakers-game)
  daily/                  Parlor Daily: #today, #play, #solved, #stats, #day=N, #play=N, #replay (play again), #r=CODE (a shared replay)
  parlor/                 the Parlor design system: bundle.js/.css (unmodified) + generated tokens.css
  copy/en.json            all user-facing text (see Editing the text)
  js/
    strings.js            t() / tp(): loads copy/en.json, fills {placeholders}, plurals; dsText() / localize() for design-system text
    engine.js             FreeCell-family rules on top of Parlor.rules: moves, auto-moves, hints, replay
    table.js              renders FreeCellTable; pointer + keyboard input, drag ghost, undo, timer, save/resume
    daily.js              date → daily number → deal, streaks, share grid + text, watched-first days
    replay-code.js        replay code v1: action log ⇄ base64url (16 positions, one byte per move, CRC-8)
    replay-view.js        #r=CODE: the spoiler gate, "Watch without solving" confirm, the replay viewer
    motion.js             how cards move: momentum tilt, drop spring, auto-play glide and stagger
    share.js              share card (canvas PNG), Web Share → clipboard → download fallbacks, replay QR
    pwa.js / sw.js        install prompt, iOS hint, update-between-games, offline cache
    stats-file.js         export/import of Daily results + game stats (merge, never overwrite)
    analytics.js          launch-metrics events, queued on-device only (no network until ENDPOINT is set)
  content/                packs (decks, tables, rulesets) and settings presets as JSON definitions
  vendor/qrcode.js        qrcode-generator 1.4.4 (MIT, see LICENSE-qrcode.txt), loaded only when a QR is drawn
design/                   the design specs this implements (see design/README.md)
tools/
  build.mjs               tokens.css + sw.js cache list + version.json
  solver.js               best-first FreeCell solver (fixtures, daily check); tableSolution() = moves as a player makes them
  make-fixtures.mjs       writes tests/fixtures/solutions.json (stored solutions for every deal the tests play)
  daily-check.mjs         optional: solve the real upcoming Dailies, play today's real Daily end to end
  test.mjs                test runner: picks suites from changed files (see Tests)
tests/shared.test.mjs     a game goes to another screen as text and comes back the same; bad ones are refused
tests/copy.test.mjs       every word comes from en.json (JS, HTML, design-system text)
tests/replay-code.test.mjs  replay codes round-trip real Daily solves with undos and restarts
tests/fixtures.mjs        the deals tests need (NEEDED), the pinned e2e date, and the fixture loader
tests/fixtures.test.mjs   every stored solution is there and still wins
tests/fixtures/solutions.json  generated; don't edit by hand
tests/e2e.py              Playwright: plays full games through the UI, checks offline + share card, shares and opens a replay
```

## Parlor Lab (tinkering)

A hidden page at `/lab/` for trying out drag feel, motion, colours and fonts on a real sandbox table.

- **Get there:** add `?lab=1` to any page, or tap the Parlor wordmark 7 times on the home screen. Once on, Lab shows up in each game's Menu and as a LAB link on the home screen. `?lab=0` or *Turn Lab off* hides it again.
- **Drag & motion:** drag threshold, double-tap window, drop target rule, tilt, drop glide and overshoot, auto-play speed and easing, card fan. Each shows the shipped value and has its own Reset.
- **Theme & type:** day and night colours, with contrast checks against what each colour sits on, plus display and UI fonts.
- **Apply to my games:** off by default, so changes stay in the sandbox. When it's on, games use your values and the bar shows **· LAB**. Games played with Lab applied don't count toward stats or the Daily streak.
- **Export / Import:** values live in this browser (`parlor.lab.v1`). Export copies them as JSON. Paste that JSON into a chat to ship the values as new defaults, or Import it on another device.

## Notes and next steps

- **Deal 11982** is the one unsolvable deal in 1–32000. Random deals and the daily skip it. `node tools/test.mjs --daily-check --days N` runs the solver over upcoming daily deals before they go live.
- **Daily ranking** ("faster than 68% of players"), **launch metrics** and **tips** need a backend. Events are already named and shaped per the Metrics design in `js/analytics.js`. Set `ENDPOINT` there, and `TIP_URL` in `js/daily-page.js`, when ready.
- Only the **free** packs (Parchment deck, Baker's Game) are registered. Paid and earned packs need an ownership check first (see `design/system/content-model.md`).
- **Klondike and Spider** are written as code (`site/js/solitaire.js`) rather than the content model's vocabulary; `stock.draw` and `complete` would let them become plain ruleset definitions later.
