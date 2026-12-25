// Runs the tests that matter for what changed (plain Node, no dependencies).
//
//   node tools/test.mjs                  tests relevant to changes vs origin/main (commits, staged,
//                                        unstaged and untracked files)
//   node tools/test.mjs --all            everything
//   node tools/test.mjs --base main      compare against another ref
//   node tools/test.mjs site/js/share.js pretend these files changed
//   node tools/test.mjs --dry-run        only print the plan
//   node tools/test.mjs --e2e            all e2e functions (plus the fixtures check)
//   node tools/test.mjs --daily-check [--days 2]
//                                        optional, slow: solve the real upcoming Dailies and play
//                                        today's real Daily end to end (see tools/daily-check.mjs)
//
// e2e needs Python Playwright; set CHROME=/path/to/chrome to use an installed Chrome. If BASE isn't
// set, a static server is started on a free port for the run. Screenshots go to OUT (default /tmp).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');

// ---------- suites ----------
const NODE = {
  copy: 'tests/copy.test.mjs',
  fixtures: 'tests/fixtures.test.mjs',
  'replay-code': 'tests/replay-code.test.mjs',
  solitaire: 'tests/solitaire.test.mjs',
  peaks: 'tests/peaks.test.mjs',
  toss: 'tests/toss.test.mjs',
  shared: 'tests/shared.test.mjs',
};
const E2E = ['play', 'pwa', 'calendar', 'replays', 'nextcards', 'lab', 'solitaire', 'trackpad', 'peaks', 'desk', 'dwell', 'sound', 'packs', 'packscreens', 'create', 'settingsnav', 'toss', 'home', 'together']; // functions in tests/e2e.py, run in this order
const e2e = (...names) => names.map((n) => 'e2e:' + n);
const ALL_E2E = e2e(...E2E);
const ALL = [...Object.keys(NODE), ...ALL_E2E];

// ---------- what to run for which files ----------
// For each changed file the FIRST rule whose pattern matches decides what it adds, so specific
// rules come before catch-alls. A file no rule matches runs EVERYTHING, so a new kind of file is
// never silently untested. Patterns: * = within a folder, ** = any depth. When unsure, list more
// suites, not fewer. e2e functions: play = a FreeCell deal + today's Daily (taps, drags, undo,
// reload-resume); pwa = launcher, offline via the service worker, share card; calendar = Stats
// calendar + late solve; replays = restart, share sheet, replay gate/viewer, watched-first.
const MAP = [
  // The runner itself, and the core everything sits on: all of it.
  [['tools/test.mjs', 'site/js/engine.js', 'site/js/table.js', 'site/js/strings.js', 'site/js/store.js', 'site/js/boot.js',
    'site/js/daily.js', 'site/js/lab.js', 'site/content/**', 'site/parlor/**', 'design/tokens.json'], ALL],
  // All visible text: the copy scan, and e2e finds buttons by name and checks some lines word for word.
  [['site/copy/**'], ['copy', ...ALL_E2E]],
  // Replay codes: the format test and the e2e that wins games (the table writes a code on every win).
  [['site/js/replay-code.js'], ['copy', 'replay-code', 'e2e:play', 'e2e:calendar', 'e2e:replays']],
  [['site/js/replay-view.js'], ['copy', 'e2e:replays']],
  [['site/js/lab-page.js', 'site/lab/**'], ['copy', 'e2e:lab', 'e2e:trackpad']],
  [['site/js/trackpad.js'], ['copy', 'e2e:trackpad', 'e2e:toss']],
  [['site/js/recorder.js'], ['copy', 'e2e:desk']],
  [['site/js/shared.js', 'tests/shared.test.mjs'], ['copy', 'shared', 'e2e:together']],
  [['site/js/dwell.js'], ['copy', 'e2e:dwell']],
  [['site/js/settings-home.js'], ['copy', 'e2e:settingsnav', 'e2e:nextcards', 'e2e:solitaire', 'e2e:dwell', 'e2e:sound', 'e2e:packs', 'e2e:packscreens']],
  [['site/js/sound.js'], ['copy', 'e2e:sound', 'e2e:packs', 'e2e:play']],
  [['site/js/packs.js', 'site/js/pack-screens.js'], ['copy', 'e2e:packs', 'e2e:packscreens', 'e2e:create', 'e2e:lab']],
  [['site/js/create-page.js', 'site/js/pixel.js', 'site/js/crop.js', 'site/js/mic.js', 'site/create/**'], ['copy', 'e2e:create']],
  [['site/js/share.js'], ['copy', 'e2e:pwa', 'e2e:replays']],
  [['site/vendor/**'], ['e2e:replays']], // the QR code library
  [['site/js/motion.js'], ['copy', 'e2e:play', 'e2e:calendar', 'e2e:replays']],
  [['site/js/celebrate.js'], ['copy', 'e2e:play', 'e2e:calendar']],
  [['site/js/solitaire.js', 'site/klondike/**', 'site/spider/**', 'tests/solitaire.test.mjs'], ['copy', 'solitaire', 'e2e:solitaire']],
  [['site/js/peaks.js', 'site/tripeaks/**', 'site/pyramid/**', 'tests/peaks.test.mjs'], ['copy', 'peaks', 'e2e:peaks']],
  [['site/js/toss.js', 'site/js/toss-page.js', 'site/toss/**', 'tests/toss.test.mjs'], ['copy', 'toss', 'e2e:toss']],
  [['site/js/solitaire-page.js'], ['copy', 'e2e:solitaire', 'e2e:peaks']],
  [['site/js/launcher.js', 'site/index.html', 'site/icons/**'], ['copy', 'e2e:pwa', 'e2e:home']],
  [['site/js/freecell-page.js', 'site/freecell/**'], ['copy', 'e2e:play', 'e2e:pwa', 'e2e:together']],
  // Loaded on every page (service worker, install prompt, events, backups) and the daily pages.
  [['site/js/daily-page.js', 'site/daily/**', 'site/sw.js', 'site/manifest.webmanifest', 'site/version.json', 'site/js/pwa.js',
    'site/js/analytics.js', 'site/js/stats-file.js', 'tools/build.mjs', 'tools/build-tokens.mjs'], ['copy', ...ALL_E2E]],
  // Anything else on the site: the copy scan and every e2e function.
  [['site/**'], ['copy', ...ALL_E2E]],
  // Tests and their data.
  [['tests/copy.test.mjs'], ['copy']],
  [['tests/replay-code.test.mjs'], ['replay-code']],
  [['tests/fixtures.test.mjs', 'tools/make-fixtures.mjs'], ['fixtures']],
  [['tests/node-env.mjs'], ['fixtures', 'replay-code']],
  [['tests/fixtures.mjs', 'tests/fixtures/**'], ['fixtures', 'replay-code', 'e2e:play', 'e2e:calendar', 'e2e:replays']],
  [['tests/e2e.py'], ALL_E2E],
  // Tests don't run the solver (they read fixtures): check the stored lines still win. Run
  // --daily-check by hand to try the solver on real upcoming deals.
  [['tools/solver.js', 'tools/daily-check.mjs'], ['fixtures', 'replay-code']],
  // Docs and repo meta: no code runs from these.
  [['*.md', '**/*.md', 'LICENSE*', '.gitignore', '.github/**', 'design/**'], []],
];

const toRe = (glob) => new RegExp('^' + glob.split(/(\*\*\/?|\*)/).map((part) =>
  part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('') + '$');
const RULES = MAP.map(([globs, suites]) => ({ res: globs.map(toRe), suites }));

export function plan(files) {
  const picked = new Set(), why = new Map(), unknown = [];
  for (const f of files) {
    const rule = RULES.find((r) => r.res.some((re) => re.test(f)));
    if (!rule) { unknown.push(f); ALL.forEach((s) => picked.add(s)); continue; }
    for (const s of rule.suites) { picked.add(s); if (!why.has(s)) why.set(s, f); }
  }
  // e2e reads stored solutions: check them first so a stale file fails fast with a clear message.
  if ([...picked].some((s) => s.startsWith('e2e:'))) { picked.add('fixtures'); if (!why.has('fixtures')) why.set('fixtures', '(e2e reads fixtures)'); }
  return { suites: ALL.filter((s) => picked.has(s)), why, unknown };
}

// ---------- changed files ----------
const git = (...a) => execFileSync('git', a, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('\n').filter(Boolean);
function changedFiles(base) {
  const files = new Set();
  let committed;
  try { committed = git('diff', '--name-only', `${base}...HEAD`); } catch {
    try { committed = git('diff', '--name-only', base, 'HEAD'); } catch { return null; } // shallow history: compare trees
  }
  committed.forEach((f) => files.add(f));
  try { git('diff', '--name-only', 'HEAD').forEach((f) => files.add(f)); } catch { /* no HEAD yet */ }
  try { git('ls-files', '--others', '--exclude-standard').forEach((f) => files.add(f)); } catch { /* ignore */ }
  return [...files].sort();
}

// ---------- running ----------
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

async function startServer() {
  if (process.env.BASE) return { base: process.env.BASE, stop() {} };
  const port = await freePort();
  const child = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}/site/`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base)).ok) return { base, stop: () => child.kill() }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error('static server did not start');
}

function run(label, cmd, args, env = {}) {
  console.log(`\n── ${label} ──  ${[cmd, ...args].join(' ')}`);
  const t = performance.now();
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
  const secs = (performance.now() - t) / 1000;
  return { label, ok: r.status === 0, secs };
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (f) => args.includes(f);
  const opt = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
  const base = opt('--base') || 'origin/main';
  const days = opt('--days');
  const paths = args.filter((a, i) => !a.startsWith('--') && !['--base', '--days'].includes(args[i - 1]));

  let suites = [], why = new Map(), unknown = [], source;
  if (flag('--all')) { suites = ALL; source = '--all'; }
  else if (flag('--e2e')) { suites = ['fixtures', ...ALL_E2E]; source = '--e2e'; }
  else if (paths.length) { ({ suites, why, unknown } = plan(paths)); source = `${paths.length} file(s) given`; }
  else if (!flag('--daily-check') || flag('--changed')) {
    const files = changedFiles(base);
    if (files == null) { suites = ALL; source = `can't diff against ${base}: running everything`; }
    else { ({ suites, why, unknown } = plan(files)); source = `${files.length} file(s) changed vs ${base}`; }
  }

  console.log(`plan (${source || '--daily-check'}): ${suites.length ? suites.join(', ') : 'nothing to run'}`);
  for (const s of suites) if (why.has(s)) console.log(`  ${s.padEnd(13)} ← ${why.get(s)}`);
  if (unknown.length) console.log(`  everything   ← no rule for: ${unknown.join(', ')}`);
  if (flag('--daily-check')) console.log(`  + daily check: solve the real upcoming Dailies, play today's real Daily end to end`);
  if (flag('--dry-run')) return;

  const results = [];
  for (const s of suites.filter((x) => NODE[x])) results.push(run(s, 'node', [NODE[s]]));
  const e2eNames = suites.filter((x) => x.startsWith('e2e:')).map((x) => x.slice(4));
  const needServer = e2eNames.length || flag('--daily-check');
  const server = needServer ? await startServer() : null;
  try {
    if (e2eNames.length) results.push(run(`e2e (${e2eNames.join(', ')})`, 'python3', ['tests/e2e.py', ...e2eNames], { BASE: server.base }));
    if (flag('--daily-check')) results.push(run('daily check', 'node', ['tools/daily-check.mjs', ...(days ? ['--days', days] : []), '--e2e'], { BASE: server.base }));
  } finally { server?.stop(); }

  if (!results.length) { console.log('\nnothing to run'); return; }
  console.log('\n' + results.map((r) => `${r.ok ? 'pass' : 'FAIL'}  ${r.secs.toFixed(1).padStart(6)}s  ${r.label}`).join('\n'));
  const total = results.reduce((n, r) => n + r.secs, 0);
  console.log(`${results.every((r) => r.ok) ? 'all passed' : 'FAILED'} in ${total.toFixed(1)}s`);
  if (!results.every((r) => r.ok)) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
