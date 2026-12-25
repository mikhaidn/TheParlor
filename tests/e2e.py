"""End-to-end check in a real browser (Playwright).

  node tools/test.mjs --e2e            # easiest: starts a server on a free port and runs this
  # or by hand:
  python3 -m http.server 8765 &        # from the repo root
  pip install playwright && playwright install chromium
  python3 tests/e2e.py                 # BASE defaults to http://localhost:8765/site/
  python3 tests/e2e.py replays pwa     # only some of play / pwa / calendar / replays

No solver runs here: every deal played comes from tests/fixtures/solutions.json
(node tools/make-fixtures.mjs). "Today" is pinned (tests/fixtures.mjs → E2E_DATE, America/Chicago)
so today's Daily is the same deal on every run; PARLOR_E2E_DATE=YYYY-MM-DD overrides it (the
deal must be in the fixtures file, or point PARLOR_FIXTURES at one that has it). Card animations
run PARLOR_ANIM_RATE (default 10) times faster; every move still waits until nothing is moving.

Plays a full FreeCell deal and today's Daily through the UI (taps, drags, undo,
reload-resume), checks offline play through the service worker and the share card,
then fakes the date to Jan 21 2027 to test the Stats calendar and a late solve, then
shares a replay: restart + undo while solving, the replay link and QR, opening it as someone
who hasn't solved (gate, confirm, viewer, play from here), solving after watching, a bad link.
"""
import asyncio, base64, datetime, json, os, sys, time
from zoneinfo import ZoneInfo
from playwright.async_api import async_playwright
BASE = os.environ.get('BASE', 'http://localhost:8765/site/')
CHROME = os.environ.get('CHROME')  # optional path to a Chrome binary
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(globals().get('__file__', 'tests/e2e.py'))))
FIX_PATH = os.environ.get('PARLOR_FIXTURES') or os.path.join(ROOT, 'tests', 'fixtures', 'solutions.json')
REGENERATE = 'node tools/make-fixtures.mjs'
try:
    FIX = json.load(open(FIX_PATH))
except OSError as e:
    sys.exit(f"Can't read {FIX_PATH} ({e.strerror}). Run: {REGENERATE}")
TZ = FIX['e2eTimezone']
E2E_DATE = os.environ.get('PARLOR_E2E_DATE') or FIX['e2eDate']

def solution(deal, rules='parlor.rules.freecell'):
    s = FIX['solutions'].get(f'{rules}:{deal}')
    if not s or not s.get('moves'):
        sys.exit(f'No stored solution for {rules}:{deal} in {FIX_PATH}. Add the deal to NEEDED in tests/fixtures.mjs if it is new, then run: {REGENERATE}')
    return s['moves']

async def get_solution(pg, deal):
    return solution(deal)

# Pin "today": Date (only Date; timers, animations and performance.now run as normal) reads as
# E2E_DATE + E2E time in America/Chicago, and moves on in real time from there.
PIN_JS = """(() => {
  const R = Date, off = %d;
  function D(...a) { return new.target ? (a.length ? new R(...a) : new R(R.now() + off)) : new R(R.now() + off).toString(); }
  D.prototype = R.prototype; D.now = () => R.now() + off; D.parse = R.parse; D.UTC = R.UTC;
  globalThis.Date = D;
})();"""

async def new_ctx(b, viewport):
    ctx = await b.new_context(viewport=viewport, timezone_id=TZ)
    pinned = datetime.datetime.fromisoformat(f"{E2E_DATE}T{FIX['e2eTime']}").replace(tzinfo=ZoneInfo(TZ))
    await ctx.add_init_script(PIN_JS % int(pinned.timestamp() * 1000 - time.time() * 1000))
    return ctx

# Card glides run this many times faster (Chrome DevTools Animation.setPlaybackRate, kept across
# navigations). Every move still waits for settled(), so the same code runs and the same checks hold;
# only the waiting is shorter. Timers (the clock, replay playback, the win delay) are untouched.
# PARLOR_ANIM_RATE=1 plays at real speed.
ANIM_RATE = float(os.environ.get('PARLOR_ANIM_RATE', '10'))

async def section(pg, name):
    # Settings → one of its section pages (settings-home.js).
    await pg.locator('.pa-set-section-row', has_text=name).click()

async def new_page(ctx):
    pg = await ctx.new_page()
    if ANIM_RATE != 1:
        cdp = await ctx.new_cdp_session(pg)
        await cdp.send('Animation.enable')
        await cdp.send('Animation.setPlaybackRate', {'playbackRate': ANIM_RATE})
    return pg

async def board(pg):
    await pg.locator('.pl-board .pl-card').first.wait_for()

async def card_el(pg, pid, index):
    pile = pg.locator(f'[data-pile="{pid}"]')
    cls = await pile.get_attribute('class')
    if 'pl-card' in cls: return pile
    return pile.locator(':scope > .pl-card').nth(index)

async def settled(pg):
    # Cards glide (and auto-moves are staggered): wait until nothing is moving before aiming.
    # (Endless animations, like the recorder's blinking dot, never settle: ignore them.)
    await pg.wait_for_function("document.getAnimations().filter(a => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity).length === 0", timeout=5000)

async def tap_move(pg, m):
    await settled(pg)
    src = await card_el(pg, m['from'], m['index'])
    await src.click(position={'x': 10, 'y': 8})
    await pg.locator(f'[data-pile="{m["to"]}"]').click(position={'x': 10, 'y': 8})

async def drag_move(pg, m):
    await settled(pg)
    src = await card_el(pg, m['from'], m['index'])
    sb = await src.bounding_box()
    db = await pg.locator(f'[data-pile="{m["to"]}"]').bounding_box()
    await pg.mouse.move(sb['x']+10, sb['y']+8); await pg.mouse.down()
    await pg.mouse.move(sb['x']+30, sb['y']+30, steps=3)
    await pg.mouse.move(db['x']+db['width']/2, db['y']+20, steps=8)
    await pg.mouse.up()

async def play():
    async with async_playwright() as p:
        b = (await p.chromium.launch(executable_path=CHROME)) if CHROME else (await p.chromium.launch())
        ctx = await new_ctx(b, {'width':1280,'height':900})
        pg = await new_page(ctx)
        errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)

        # ---- FreeCell deal 1: taps for most moves, drag for some, undo once, reload mid-game ----
        await pg.goto(BASE+'freecell/?deal=1'); await board(pg)
        # A wobbly tap (a 12px drag let go back on its own pile) selects the card, like a tap.
        last = pg.locator('[data-pile="tableau.0"] .pl-card').last
        bb = await last.bounding_box(); x, y = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
        await pg.mouse.move(x, y); await pg.mouse.down(); await pg.mouse.move(x + 8, y + 9, steps=3); await pg.mouse.up()
        wobble = await pg.locator('.pl-card.is-selected').count()
        await last.click()
        print('wobbly tap selects', wobble == 1, '| tap again clears', await pg.locator('.pl-card.is-selected').count() == 0)
        assert wobble == 1 and await pg.locator('.pl-card.is-selected').count() == 0
        # A dragged card lands on the pile it overlaps most, even with the finger still on its own column:
        # grab the card by its left edge and pull it 70% of the way onto the next one.
        async def edge_drag():
            bb = await last.bounding_box()
            nxt = await pg.locator('[data-pile="tableau.1"]').bounding_box()
            x, y, dx = bb['x'] + 2, bb['y'] + bb['height'] / 2, (nxt['x'] - bb['x']) * 0.7
            await pg.mouse.move(x, y); await pg.mouse.down(); await pg.mouse.move(x + dx, y, steps=6)
            over = await pg.evaluate("([x, y]) => document.elementsFromPoint(x, y).map(e => e.closest('.pl-board > [data-pile]')?.dataset.pile).find(Boolean)", [x + dx, y])
            await pg.mouse.up(); return over
        over = await edge_drag()
        said = await pg.locator('.pa-toast').text_content()
        picked = await pg.locator('.pl-card.is-selected').count()
        print('drag by the edge: finger over', over, '| refused by the next column:', said)
        assert over == 'tableau.0' and said and picked == 0
        sol = await get_solution(pg, 1)
        print('deal 1 user moves', len(sol))
        for i, m in enumerate(sol):
            if i == 10:
                await pg.reload(); await board(pg)
                saved = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.game.freecell'))")
                print('resumed with', len(saved['moves']), 'moves, deal', saved['deal'])
            if i == 12:
                # undo then redo the same move
                await tap_move(pg, m)
                await pg.get_by_role('button', name='Undo').click()
            # No sleep between moves: every move starts with settled() (nothing animating).
            if i % 3 == 1: await drag_move(pg, m)
            else: await tap_move(pg, m)
        await pg.locator('.pl-win').wait_for(timeout=10000)
        win = await pg.locator('.pl-win').count()
        print('win dialog shown:', win == 1, await pg.locator('.pl-win-line').text_content() if win else '')
        await pg.screenshot(path=os.path.join(os.environ.get('OUT', '/tmp'), 'shot-win.png'))
        stats = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.stats.freecell'))")
        print('stats', stats)
        assert win == 1 and stats['won'] == 1

        # ---- Daily ----
        await pg.goto(BASE+'daily/')
        await pg.get_by_text('Play today’s deal').click(); await board(pg)
        deal = await pg.evaluate("import(new URL('../js/daily.js', document.baseURI).href).then(m => m.dealFor(m.dailyNumber()))")
        sol = await get_solution(pg, deal)
        print('daily deal', deal, 'user moves', len(sol))
        # hint + keyboard sanity
        await pg.get_by_role('button', name='Hint').click(); await pg.wait_for_timeout(200)
        print('hint glow count', await pg.locator('.is-hint').count())
        for i, m in enumerate(sol):
            if i % 4 == 2: await drag_move(pg, m)
            else: await tap_move(pg, m)
        await pg.wait_for_url('**#solved', timeout=10000)
        print('url after win', pg.url)
        await pg.screenshot(path=os.path.join(os.environ.get('OUT', '/tmp'), 'shot-solved.png'), full_page=True)
        rec = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.daily.v1'))")
        print('daily record', json.dumps(rec)[:300])
        await pg.goto(BASE+'daily/'); await pg.locator('.pd-hero').wait_for()
        await pg.screenshot(path=os.path.join(os.environ.get('OUT', '/tmp'), 'shot-today-done.png'), full_page=True)
        ev = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.events.v1')).map(e=>e.name)")
        print('events', ev)
        print('errors', errs)
        assert 'deal_solve' in ev and not errs
        await b.close()

async def pwa():
    async with async_playwright() as p:
        b = (await p.chromium.launch(executable_path=CHROME)) if CHROME else (await p.chromium.launch())
        ctx = await new_ctx(b, {'width':390,'height':844})
        pg = await new_page(ctx)
        errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE); 
        await pg.evaluate("navigator.serviceWorker.ready.then(()=>1)")
        # The worker pre-caches everything before it activates, then claims the page.
        await pg.wait_for_function("!!navigator.serviceWorker.controller", timeout=10000)
        print('sw controller', await pg.evaluate("!!navigator.serviceWorker.controller"))
        keys = await pg.evaluate("caches.keys().then(async ks => { const c = await caches.open(ks[0]); return [ks, (await c.keys()).length]; })")
        print('caches', keys)
        man = await pg.evaluate("fetch('manifest.webmanifest').then(r=>r.json()).then(m=>[m.start_url, m.scope, m.icons.length])")
        print('manifest', man)
        await ctx.set_offline(True)
        for path in ['', 'freecell/?deal=617', 'daily/', 'daily/?ref=share']:
            await pg.goto(BASE+path); await pg.locator('.pl-card, .pl-tile').first.wait_for()
            n = await pg.locator('.pl-card, .pl-tile').count()
            print('offline', path or '/', 'cards/tiles:', n)
            assert n > 0
        await ctx.set_offline(False)
        await pg.goto(BASE)
        # share card image
        data = await pg.evaluate("""async () => {
          const { drawShareCard } = await import(new URL('js/share.js', location.href).href);
          const grid = {spades:[0,0,0,1,1,1,2,2,3,3,3,3,3],hearts:[0,0,1,1,1,2,2,2,2,3,3,3,3],diamonds:[0,1,1,1,2,2,2,3,3,3,3,3,3],clubs:[0,0,0,0,1,1,2,2,2,3,3,3,3]};
          const blob = await drawShareCard({ n: 1, rec: { time: 221000, moves: 92, grid }, streak: 4, dateLabel: 'Wednesday, Nov 25', linkLabel: 'mikhaidn.github.io/TheParlor/daily/' });
          const buf = new Uint8Array(await blob.arrayBuffer()); let s=''; for (const c of buf) s += String.fromCharCode(c); return btoa(s);
        }""")
        open(os.path.join(os.environ.get('OUT', '/tmp'), 'share-card.png'),'wb').write(base64.b64decode(data))
        text = await pg.evaluate("""import(new URL('js/daily.js', location.href).href).then(m => m.shareText(1, {time:221000, moves:92, grid:{spades:[0,0,0,1,1,1,2,2,3,3,3,3,3],hearts:[0,0,1,1,1,2,2,2,2,3,3,3,3],diamonds:[0,1,1,1,2,2,2,3,3,3,3,3,3],clubs:[0,0,0,0,1,1,2,2,2,3,3,3,3]}}, 'https://mikhaidn.github.io/TheParlor/daily/?ref=share'))""")
        print(text)
        print('errors', errs)
        assert not errs
        await b.close()

COPY = json.load(open(os.path.join(ROOT, 'site', 'copy', 'en.json')))

CAL_SEED = """import('../js/daily.js').then(m => {
  const g={spades:[0,0,0,1,1,1,2,2,3,3,3,3,3],hearts:[0,0,1,1,1,2,2,2,2,3,3,3,3],diamonds:[0,1,1,1,2,2,2,3,3,3,3,3,3],clubs:[0,0,0,0,1,1,2,2,2,3,3,3,3]};
  const results={}, started={};
  const missed={15:1,43:1,50:1}, skipped={30:1,31:1,51:1};
  for (let n=1;n<58;n++){ if(skipped[n]) continue; started[n]=true; if(!missed[n]) results[n]={solved:true,time:(150+(n*97)%260)*1000,moves:78+(n*37)%45,undos:(n*7)%5,grid:g}; }
  localStorage.setItem('parlor.daily.v1', JSON.stringify({results, started}));
})"""

async def card_el_cal(pg, pid, index):
    pile = pg.locator(f'[data-pile="{pid}"]')
    if 'pl-card' in (await pile.get_attribute('class')): return pile
    return pile.locator(':scope > .pl-card').nth(index)
async def calendar():
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        ctx = await b.new_context(viewport={'width':390,'height':844}, timezone_id='America/Chicago')
        pg = await new_page(ctx); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
        await pg.clock.set_fixed_time(datetime.datetime(2027,1,21,15,0,0, tzinfo=datetime.timezone(datetime.timedelta(hours=-6))))
        await pg.goto(BASE+'daily/'); await pg.evaluate(CAL_SEED); await pg.reload(); await pg.locator('.pd-hero').wait_for()
        await pg.screenshot(path=os.environ.get('OUT', '/tmp') + '/shot-today-jan.png', full_page=True)
        await pg.get_by_role('link', name='Stats').click(); await pg.locator('.pd-stats-4').wait_for()
        print('stats', await pg.locator('.pd-stats-4 .pd-stat-value').all_text_contents())
        await pg.screenshot(path=os.environ.get('OUT', '/tmp') + '/shot-cal.png', full_page=True)
        await pg.get_by_role('button', name='Previous month').click(); await pg.wait_for_timeout(150)
        print('month', await pg.locator('#pd-month-h').text_content())
        await pg.get_by_role('button', name='Previous month').click(); await pg.wait_for_timeout(150)
        print('month', await pg.locator('#pd-month-h').text_content(), 'prev disabled', await pg.get_by_role('button', name='Previous month').is_disabled())
        await pg.screenshot(path=os.environ.get('OUT', '/tmp') + '/shot-cal-nov.png', full_page=True)
        await pg.get_by_role('button', name='Next month').click(); await pg.get_by_role('button', name='Next month').click(); await pg.wait_for_timeout(150)
        # select Jan 13 (missed) and play it
        await pg.locator('.pd-cal-day', has_text='13').first.click(); await pg.wait_for_timeout(150)
        print('detail', await pg.locator('.pd-detail-chip').text_content(), '|', await pg.locator('.pd-detail-note').text_content())
        await pg.get_by_role('link', name='Play this deal').click(); await board(pg)
        print('bar', await pg.locator('.pl-bar-deal').text_content(), pg.url)
        sol = solution(await pg.evaluate("import('../js/daily.js').then(m => m.dealFor(50))"))
        for m in sol:
            await settled(pg)
            await (await card_el_cal(pg, m['from'], m['index'])).click(position={'x':8,'y':6})
            await pg.locator(f'[data-pile="{m["to"]}"]').click(position={'x':8,'y':6})
        await pg.wait_for_url('**#day=50', timeout=10000)
        print('after win', pg.url, '|', await pg.locator('.pd-best').text_content())
        rec = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.daily.v1')).results[50]")
        print('late flag', rec['late'])
        assert rec['late'] is True
        await pg.screenshot(path=os.environ.get('OUT', '/tmp') + '/shot-late-result.png', full_page=True)
        await pg.locator('.pd-x').click(); await pg.wait_for_url('**#stats=50'); await pg.locator('.pd-detail-chip').wait_for()
        chip = await pg.locator('.pd-detail-chip').text_content()
        print('back at', pg.url, 'stats', await pg.locator('.pd-stats-4 .pd-stat-value').all_text_contents(), 'chip', chip)
        print('errors', errs)
        assert chip == COPY['calendar']['chip']['late'] and not errs
        await b.close()

async def replays():
    out = os.environ.get('OUT', '/tmp')
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        a = await new_ctx(b, {'width':390,'height':844})
        pg = await new_page(a); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
        await pg.goto(BASE+'daily/#play'); await board(pg)
        deal = await pg.evaluate("import(new URL('../js/daily.js', document.baseURI).href).then(m => m.dealFor(m.dailyNumber()))")
        sol = await get_solution(pg, deal)
        for i, m in enumerate(sol):
            if i == 6:
                await pg.get_by_role('button', name='Menu').click(); await pg.wait_for_timeout(200)
                await pg.screenshot(path=out + '/shot-menu-restart.png')
                n_all = await pg.get_by_role('button', name='All games').count(); print('menu has all games', n_all); assert n_all == 1
                await pg.get_by_role('button', name='Restart deal').click(); await pg.wait_for_timeout(300)
                print('after restart moves', await pg.evaluate("JSON.parse(localStorage.getItem('parlor.daily.game')).moves.length"), 'toast', await pg.locator('.pa-toast.is-on').text_content())
                await pg.screenshot(path=out + '/shot-restart-toast.png')
                await pg.locator('.pa-toast-action').click(); await pg.wait_for_timeout(300)
                print('after toast undo moves', await pg.evaluate("JSON.parse(localStorage.getItem('parlor.daily.game')).moves.length"))
                await pg.locator('.pl-bar-actions').get_by_role('button', name='Restart', exact=True).click(); await pg.wait_for_timeout(300)
                print('bar restart moves', await pg.evaluate("JSON.parse(localStorage.getItem('parlor.daily.game')).moves.length"), 'sheet open', await pg.locator('.pl-scrim').count())
                await pg.screenshot(path=out + '/shot-bar-restart.png')
                await pg.locator('.pa-toast-action').click(); await pg.wait_for_timeout(300)
                print('bar restart undone moves', await pg.evaluate("JSON.parse(localStorage.getItem('parlor.daily.game')).moves.length"))
            if i == 9:
                await tap_move(pg, sol[i])
                await pg.get_by_role('button', name='Undo').click()
            await tap_move(pg, m)
        await pg.wait_for_url('**#solved', timeout=10000)
        rec = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.daily.v1')).results")
        r = list(rec.values())[0]; code = r['code']
        print('solved', pg.url, 'moves', r['moves'], 'undos', r['undos'], 'code chars', len(code or ''))
        assert code and pg.url.endswith('#solved')
        print('watch link', await pg.get_by_role('link', name='Watch your replay').count(), 'play again', await pg.get_by_role('link', name='Play again').count())
        await pg.get_by_role('button', name='Share result').click(); await pg.wait_for_timeout(300)
        await pg.get_by_role('switch', name='Add a replay link').click(); await pg.wait_for_timeout(600)
        print('preview has link', 'Watch how: ' in await pg.locator('.pd-share-preview').text_content(), 'qr', await pg.locator('.pd-share-qr svg.pd-qr').count())
        await pg.screenshot(path=out + '/shot-share-replay.png')
        await pg.keyboard.press('Escape')
        # own replay opens without the gate
        await pg.goto(BASE+'daily/#r=' + code); await pg.locator('.pr-viewer, .pr-gate').first.wait_for()
        viewer, gate = await pg.locator('.pr-viewer').count(), await pg.locator('.pr-gate').count()
        print('own replay viewer', viewer, 'gate', gate)
        assert viewer == 1 and gate == 0

        # someone who hasn't solved it
        bctx = await new_ctx(b, {'width':390,'height':844})
        q = await new_page(bctx); q.on('pageerror', lambda e: errs.append(str(e))); q.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
        await q.goto(BASE+'daily/?ref=replay#r=' + code); await q.locator('.pr-gate h1').wait_for()
        print('gate', await q.locator('.pr-gate h1').text_content(), '|', await q.locator('.pr-head p').text_content())
        await q.screenshot(path=out + '/shot-replay-gate.png')
        await q.get_by_role('button', name='Watch without solving').click(); await q.wait_for_timeout(300)
        print('confirm', await q.locator('.pl-sheet-title').text_content())
        await q.screenshot(path=out + '/shot-replay-confirm.png')
        await q.get_by_role('button', name='Watch anyway').click(); await q.wait_for_timeout(500)
        print('watched flag', await q.evaluate("JSON.parse(localStorage.getItem('parlor.daily.v1')).watched"))
        for _ in range(12): await q.get_by_role('button', name='Next move').click()
        await q.wait_for_timeout(200)
        print('step', await q.locator('.pr-step').text_content(), '|', await q.locator('.pr-desc').text_content(), '| cards', await q.locator('.pr-board .pl-card').count())
        await q.screenshot(path=out + '/shot-replay-viewer.png')
        await q.get_by_role('button', name='Play', exact=True).click(); await q.wait_for_timeout(1600)
        await q.get_by_role('button', name='Pause').click()
        print('after play', await q.locator('.pr-step').text_content())
        await q.locator('.pr-seg').nth(1).click(); await q.wait_for_timeout(200)
        print('clean line', await q.locator('.pr-seg').nth(1).text_content(), await q.locator('.pr-step').text_content())
        await q.get_by_role('button', name='Play from here').click(); await q.wait_for_timeout(600)
        print('practice', await q.locator('.pl-bar-deal').text_content(), 'stats', await q.locator('.pl-stat-value').all_text_contents())
        # solve today after watching: counts as Solved, not the streak
        # Same document as the practice table: give the hash route time to swap boards.
        await q.goto(BASE+'daily/#play'); await q.wait_for_timeout(500)
        await board(q)
        for m in sol: await tap_move(q, m)
        await q.wait_for_url('**#solved', timeout=10000)
        rr = await q.evaluate("JSON.parse(localStorage.getItem('parlor.daily.v1'))")
        print('after watching then solving', q.url, 'watched', list(rr['results'].values())[0]['watched'])
        await q.goto(BASE+'daily/#stats'); await q.locator('.pd-detail-chip').wait_for()
        streak, chip = (await q.locator('.pd-stats-4 .pd-stat-value').all_text_contents())[0], await q.locator('.pd-detail-chip').text_content()
        print('streak', streak, 'chip', chip)
        assert list(rr['results'].values())[0]['watched'] is True and streak == '0' and chip == COPY['calendar']['chip']['watched']
        await q.screenshot(path=out + '/shot-cal-watched.png', full_page=True)
        await q.goto(BASE+'daily/#r=AQYAAgDGnot-a-real-code'); await q.locator('.pr-gate h1').wait_for()
        bad = await q.locator('.pr-gate h1').text_content()
        print('bad link', bad)
        print('errors', errs)
        assert bad == COPY['replay']['broken'] and not errs
        await b.close()

async def nextcards():
    # Settings → Highlight next cards marks the lowest card of each suit not yet home.
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'freecell/?deal=617'); await board(pg)
        before = await pg.locator('.pl-card.is-next').count()
        await pg.get_by_role('button', name='Menu').click()
        await pg.get_by_role('button', name='Settings').click()
        await section(pg, 'Help')
        await pg.get_by_role('switch', name='Highlight next cards').click()
        await pg.keyboard.press('Escape'); await pg.wait_for_selector('.pl-scrim', state='detached')
        labels = await pg.locator('.pl-card.is-next').evaluate_all("e => e.map(x => x.getAttribute('aria-label'))")
        print('next cards: before', before, 'after', sorted(labels))
        assert before == 0 and sorted(labels) == ['Ace of clubs', 'Ace of diamonds', 'Ace of hearts', 'Ace of spades']
        print('errors', errs); assert not errs
        await b.close()

async def lab():
    # Parlor Lab: knobs take effect and export; Apply carries them into games with a LAB marker.
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':1280,'height':900})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'lab/'); await board(pg)
        tabs = await pg.locator('.lab-tab').all_text_contents()
        await pg.get_by_role('tab', name='Drag & motion').click()
        await pg.locator('#knob-drop_overshoot').fill('8')
        await pg.get_by_role('radio', name='Under finger').click()
        motion = await pg.evaluate("import('../js/motion.js').then(x => x.MOTION.dropOvershoot)")
        exp = json.loads(await pg.locator('#lab-export').input_value())
        print('lab tabs', tabs, '| overshoot', motion, '| export', exp)
        assert tabs == ['Controls', 'Drag & motion', 'Theme & type', 'Flags'] and motion == 8
        assert exp == {'app': 'parlor', 'lab': 1, 'overrides': {'drop.overshoot': 8, 'drop.rule': 'pointer'}}
        # Lab → Win: every win animation plays over the sandbox table and cleans up after itself.
        played = []
        for name in ['Ink trail', 'Share grid', 'Shuffle back', 'Royal procession', 'Flip wave', 'Seal', 'Cascade']:
            await pg.get_by_role('radio', name=name).click()
            await pg.locator('#lab-play-win').click()
            await pg.locator('.pa-cascade').wait_for(state='attached')
            await pg.locator('.pa-cascade').wait_for(state='detached', timeout=15000)
            played.append(name)
        print('lab wins played', played)
        await pg.evaluate("localStorage.removeItem('parlor.lab.v1')")
        await pg.get_by_role('tab', name='Theme & type').click()
        await pg.get_by_label('felt colour', exact=True).fill('#2d6e8a')
        felt = await pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--felt').trim()")
        print('lab felt', felt); assert felt == '#2d6e8a'
        await pg.get_by_role('switch', name='Apply to my games').click()
        await pg.goto(BASE+'daily/#play'); await board(pg)
        bar = await pg.locator('.pl-bar-deal').text_content()
        dfelt = await pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--felt').trim()")
        await pg.get_by_role('button', name='Menu').click()
        lab_item = await pg.get_by_role('button', name='Lab', exact=True).count()
        print('daily with Lab applied:', bar, dfelt, 'menu Lab', lab_item)
        assert bar.endswith('· LAB') and dfelt == '#2d6e8a' and lab_item == 1
        await pg.goto(BASE+'lab/'); await board(pg)
        await pg.get_by_role('button', name='Reset all').click()
        count = await pg.locator('.lab-count').text_content()
        await pg.get_by_role('switch', name='Apply to my games').click()
        await pg.goto(BASE+'daily/#play'); await board(pg)
        bar2 = await pg.locator('.pl-bar-deal').text_content()
        print('after reset:', count, '| daily bar', bar2); assert count == 'No changes' and 'LAB' not in bar2
        print('errors', errs); assert not errs
        await b.close()

async def solitaire():
    # Klondike and Spider through the UI: the stock draws and deals, a column move turns the card
    # under it face up, undo, reload-resume, the Settings options, and the launcher tiles.
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'klondike/?deal=42'); await board(pg)
        piles = await pg.locator('.pl-board > [data-pile]').evaluate_all("e => e.map(x => x.dataset.pile)")
        assert piles[:2] == ['stock.0', 'waste.0'] and len([x for x in piles if x.startswith('tableau')]) == 7, piles
        down = await pg.locator('.pl-board .pl-card.pl-down').count()
        await pg.locator('[data-pile="stock.0"]').click(); await settled(pg)
        waste = await pg.locator('[data-pile="waste.0"] .pl-card:not(.pl-down)').count()
        title = await pg.locator('.pl-bar-title').text_content()
        print('klondike:', title, '| face-down', down, '| waste after a draw', waste)
        assert title == 'Klondike' and down == 21 + 1 and waste == 1   # 21 in the columns + the stock's top card
        # Play the first column-to-column or waste move the engine suggests, by tapping.
        mv = await pg.evaluate("""async () => {
          const { createEngine } = await import('../js/engine.js');
          const e = createEngine(window.Parlor, 'parlor.rules.klondike');
          let s = e.initial(42); s = e.apply(s, e.stockMove(s));
          return e.legalMoves(s).filter((m) => m.kind !== 'stock' && m.kind !== 'foundation')[0] || null;
        }""")
        print('klondike move', mv)
        if mv:
            if mv['from'] == 'waste.0': await pg.locator('[data-pile="waste.0"]').click(position={'x': 10, 'y': 8})
            else:
                n = await pg.locator(f'[data-pile="{mv["from"]}"] > .pl-card').count()
                await pg.locator(f'[data-pile="{mv["from"]}"] > .pl-card').nth(n - 1).click(position={'x': 10, 'y': 8})
            await pg.locator(f'[data-pile="{mv["to"]}"]').click(position={'x': 10, 'y': 8}); await settled(pg)
        moves = await pg.locator('.pl-stat-value').nth(1).text_content()
        await pg.reload(); await board(pg)
        moves2 = await pg.locator('.pl-stat-value').nth(1).text_content()
        print('klondike moves', moves, 'after reload', moves2); assert moves == moves2 and int(moves) >= 1
        await pg.get_by_role('button', name='Undo').click(); await settled(pg)
        moves3 = await pg.locator('.pl-stat-value').nth(1).text_content()
        assert int(moves3) == int(moves) - 1, (moves, moves3)
        # Settings → Klondike → Draw: Three applies to the next game.
        await pg.get_by_role('button', name='Menu').click(); await pg.get_by_role('button', name='Settings').click()
        await section(pg, 'Games')
        await pg.locator('.pl-set-group', has_text='Klondike').get_by_role('radio', name='Three').click()
        await pg.keyboard.press('Escape'); await pg.wait_for_selector('.pl-scrim', state='detached')
        # A fixed deal (a random one can send a drawn ace straight home, leaving two showing).
        await pg.goto(BASE+'klondike/?deal=42'); await board(pg); await settled(pg)
        await pg.locator('[data-pile="stock.0"]').click(); await settled(pg)
        fanned = await pg.locator('[data-pile="waste.0"] > .pl-card').count()
        print('draw three: waste shows', fanned); assert fanned == 3
        await pg.get_by_role('button', name='Menu').click(); await pg.get_by_role('button', name='How to play').click()
        rules = await pg.locator('.pl-sheet-title').text_content(); print('rules:', rules); assert rules == 'How to play Klondike'
        await pg.keyboard.press('Escape')
        # Spider: ten columns, a deal puts one face-up card on each.
        await pg.goto(BASE+'spider/?deal=5'); await board(pg)
        cols = [await pg.locator(f'[data-pile="tableau.{i}"] > .pl-card').count() for i in range(10)]
        await pg.locator('[data-pile="stock.0"]').click(); await settled(pg)
        cols2 = [await pg.locator(f'[data-pile="tableau.{i}"] > .pl-card').count() for i in range(10)]
        tops = await pg.locator('[data-pile^="tableau."] > .pl-card:last-child.pl-down').count()
        print('spider columns', cols, '→', cols2)
        assert cols == [6]*4 + [5]*6 and cols2 == [c + 1 for c in cols] and tops == 0
        ids = await pg.locator('.pl-board .pl-card[data-cid]').evaluate_all("e => e.map(x => x.dataset.cid)")
        assert len(ids) == len(set(ids)), 'every drawn card has its own id'
        await pg.goto(BASE); await pg.locator('.pl-tile').first.wait_for()
        tiles = await pg.locator('.pl-tile:not([aria-disabled])').all_text_contents()
        print('launcher tiles', [t[:30] for t in tiles])
        assert any('Klondike' in t for t in tiles) and any('Spider' in t for t in tiles)
        print('errors', errs); assert not errs
        await b.close()

async def trackpad():
    # Parlor Lab → Trackpad mode: a pad under the sandbox table steers a cursor. Two-finger tap
    # clicks (pick up a card, drop it on a free cell); holding the second finger drags.
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'lab/'); await board(pg)
        await pg.get_by_role('tab', name='Controls').click()
        await pg.locator('.lab-group', has_text='Trackpad mode').get_by_role('radio', name='On', exact=True).click()
        await pg.locator('.pa-trackpad').wait_for()
        await pg.evaluate("scrollTo(0, 0)"); await pg.wait_for_timeout(100)
        await pg.evaluate("document.querySelector('.lab-table').scrollIntoView({ block: 'start' })"); await pg.wait_for_timeout(100)
        helpers = r"""
          window.__tp = (() => {
            const pad = document.querySelector('.pa-trackpad'), r = pad.getBoundingClientRect();
            const at = { 1: { x: r.left + 40, y: r.top + 40 }, 2: { x: r.left + 120, y: r.top + 60 } };
            const ev = (type, id) => pad.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: at[id].x, clientY: at[id].y, isPrimary: id === 1 }));
            const cur = () => { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(document.querySelector('.pa-cursor').style.transform); return { x: +m[1], y: +m[2] }; };
            return {
              down: (id) => ev('pointerdown', id), up: (id) => ev('pointerup', id),
              steer(tx, ty, steps = 6) {   // move finger 1 until the cursor sits on (tx, ty)
                for (let n = 0; n < 40; n++) {
                  const c = cur(), dx = tx - c.x, dy = ty - c.y;
                  if (Math.abs(dx) < 1.5 && Math.abs(dy) < 1.5) return true;
                  at[1].x += dx / 2.2 / 2; at[1].y += dy / 2.2 / 2; ev('pointermove', 1);
                }
                return false;
              },
              cur,
            };
          })();"""
        await pg.evaluate(helpers)
        # Aim at the bottom card of the first column, then a second-finger tap.
        tgt = await pg.evaluate("(() => { const c = [...document.querySelectorAll('[data-pile=\"tableau.0\"] > .pl-card')].pop().getBoundingClientRect(); return { x: c.left + 10, y: c.top + 8 }; })()")
        n0 = await pg.evaluate("(() => document.querySelectorAll('[data-pile=\"tableau.0\"] > .pl-card').length)()")
        await pg.evaluate("(t) => { __tp.down(1); __tp.steer(t.x, t.y); __tp.down(2); __tp.up(2); }", tgt)
        selected = await pg.locator('[data-pile="tableau.0"] .pl-card.is-selected').count()
        cell = await pg.evaluate("(() => { const c = document.querySelector('[data-pile=\"cell.0\"]').getBoundingClientRect(); return { x: c.left + c.width / 2, y: c.top + c.height / 2 }; })()")
        await pg.evaluate("(t) => { __tp.steer(t.x, t.y); __tp.down(2); __tp.up(2); }", cell); await settled(pg)
        # The card left its column (an ace or two goes straight on home from the cell, so count the column).
        n1 = await pg.evaluate("(() => document.querySelectorAll('[data-pile=\"tableau.0\"] > .pl-card').length)()")
        print('trackpad: selected', selected, '| column 1 cards', n0, '→', n1)
        assert selected == 1 and n1 < n0
        # Drag: hold the second finger on the next column's bottom card, steer to cell 1, lift.
        tgt = await pg.evaluate("(() => { const c = [...document.querySelectorAll('[data-pile=\"tableau.1\"] > .pl-card')].pop().getBoundingClientRect(); return { x: c.left + 10, y: c.top + 8 }; })()")
        cell1 = await pg.evaluate("(() => { const c = document.querySelector('[data-pile=\"cell.1\"]').getBoundingClientRect(); return { x: c.left + c.width / 2, y: c.top + c.height / 2 }; })()")
        m0 = await pg.evaluate("(() => document.querySelectorAll('[data-pile=\"tableau.1\"] > .pl-card').length)()")
        await pg.evaluate("(t) => { __tp.steer(t.x, t.y); __tp.down(2); }", tgt)
        await pg.evaluate("(t) => __tp.steer(t.x, t.y)", cell1)
        ghost = await pg.locator('.pa-ghost').count()
        await pg.evaluate("() => { __tp.up(2); __tp.up(1); }"); await settled(pg)
        m1 = await pg.evaluate("(() => document.querySelectorAll('[data-pile=\"tableau.1\"] > .pl-card').length)()")
        print('trackpad drag: ghost while dragging', ghost, '| column 2 cards', m0, '→', m1)
        assert ghost == 1 and m1 < m0
        # Tap, then touch and hold: a drag, like a laptop trackpad (column 3 → free cell 3).
        tgt = await pg.evaluate("(() => { const c = [...document.querySelectorAll('[data-pile=\"tableau.2\"] > .pl-card')].pop().getBoundingClientRect(); return { x: c.left + 10, y: c.top + 8 }; })()")
        cell2 = await pg.evaluate("(() => { const c = document.querySelector('[data-pile=\"cell.2\"]').getBoundingClientRect(); return { x: c.left + c.width / 2, y: c.top + c.height / 2 }; })()")
        k0 = await pg.evaluate("(() => document.querySelectorAll('[data-pile=\"tableau.2\"] > .pl-card').length)()")
        await pg.evaluate("(t) => { __tp.down(1); __tp.steer(t.x, t.y); __tp.up(1); __tp.down(1); __tp.up(1); __tp.down(1); }", tgt)
        await pg.wait_for_timeout(260)
        await pg.evaluate("(t) => __tp.steer(t.x, t.y)", cell2)
        ghost2 = await pg.locator('.pa-ghost').count()
        await pg.evaluate("() => __tp.up(1)"); await settled(pg)
        k1 = await pg.evaluate("(() => document.querySelectorAll('[data-pile=\"tableau.2\"] > .pl-card').length)()")
        print('trackpad tap-and-hold drag: ghost', ghost2, '| column 3 cards', k0, '→', k1)
        assert ghost2 == 1 and k1 < k0
        # A lift the pad never hears (iPhone: the table re-renders, or a win/menu sheet covers the pad,
        # while a finger is down) mustn't leave the pad thinking a finger is still on it.
        moved = await pg.evaluate(r"""() => {
          const pad = document.querySelector('.pa-trackpad'), r = pad.getBoundingClientRect();
          const ev = (el, type, id, x, primary = true) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: r.top + 40, isPrimary: primary }));
          const curX = () => +/translate\(([-\d.]+)px/.exec(document.querySelector('.pa-cursor').style.transform)[1];
          const swipe = (id) => { const a = curX(); ev(pad, 'pointerdown', id, r.left + 40); for (let i = 1; i <= 5; i++) ev(pad, 'pointermove', id, r.left + 40 + i * 8); ev(pad, 'pointerup', id, r.left + 80); return curX() - a; };
          // 1. The lift lands on something else (a sheet over the pad): heard on the window.
          ev(pad, 'pointerdown', 21, r.left + 40); ev(document.body, 'pointerup', 21, r.left + 40);
          const afterElsewhere = swipe(22);
          // 2. The lift never arrives at all: the next first finger starts fresh.
          ev(pad, 'pointerdown', 23, r.left + 40);
          const afterLost = swipe(24);
          return [afterElsewhere, afterLost];
        }""")
        print('trackpad after a lift it never heard: cursor moved', moved)
        assert moved[0] < -20 or moved[0] > 20
        assert moved[1] < -20 or moved[1] > 20
        print('errors', errs); assert not errs
        await b.close()

async def peaks():
    # TriPeaks and Pyramid through the UI: one-tap plays, pairs by two taps, the stock, undo, resume.
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        legal = """async ([id, deal, steps]) => {
          const { createEngine } = await import('../js/engine.js');
          const e = createEngine(window.Parlor, id); let s = e.initial(deal);
          for (const m of steps) s = e.apply(s, m);
          return e.legalMoves(s);
        }"""
        # TriPeaks: draw until a card plays, then play it with one tap.
        await pg.goto(BASE+'tripeaks/?deal=17'); await board(pg)
        assert await pg.locator('.pa-free-board > [data-pile^="peak."]').count() == 28
        steps = []
        for n in range(23):
            moves = await pg.evaluate(legal, ['parlor.rules.tripeaks', 17, steps])
            play = [m for m in moves if m['kind'] == 'play']
            if play: break
            await pg.locator('[data-pile="stock.0"]').click(); await settled(pg)
            steps.append({'from': 'stock.0', 'index': 22 - n, 'to': 'waste.0'})
        assert play, 'a card became playable'
        before = await pg.locator('.pa-free-board > [data-pile^="peak."]').count()
        await pg.locator(f'[data-pile="{play[0]["from"]}"]').click(); await settled(pg)
        after = await pg.locator('.pa-free-board > [data-pile^="peak."]').count()
        moves_shown = await pg.locator('.pl-stat-value').nth(1).text_content()
        print('tripeaks: draws', len(steps), '| peaks', before, '→', after, '| moves', moves_shown)
        assert after == before - 1 and int(moves_shown) == len(steps) + 1
        await pg.reload(); await board(pg)
        assert await pg.locator('.pa-free-board > [data-pile^="peak."]').count() == after, 'resumes'
        await pg.get_by_role('button', name='Undo').click(); await settled(pg)
        assert await pg.locator('.pa-free-board > [data-pile^="peak."]').count() == before
        # Pyramid: a king goes with one tap; a pair goes with two taps.
        await pg.goto(BASE+'pyramid/?deal=23'); await board(pg)
        moves = await pg.evaluate(legal, ['parlor.rules.pyramid', 23, []])
        king = [m for m in moves if m['kind'] == 'king'][0]
        await pg.locator(f'[data-pile="{king["from"]}"]').click(); await settled(pg)
        steps = [{'from': king['from'], 'index': king['index'], 'to': king['to']}]
        gone = await pg.locator(f'.pa-free-board > [data-pile="{king["from"]}"]').count()
        moves = await pg.evaluate(legal, ['parlor.rules.pyramid', 23, steps])
        pair = [m for m in moves if m['kind'] == 'pair']
        while not pair:
            await pg.locator('[data-pile="stock.0"]').click(); await settled(pg)
            st = await pg.evaluate("""async ([steps]) => { const { createEngine } = await import('../js/engine.js'); const e = createEngine(window.Parlor, 'parlor.rules.pyramid'); let s = e.initial(23); for (const m of steps) s = e.apply(s, m); return e.stockMove(s); }""", [steps])
            steps.append({'from': st['from'], 'index': st['index'], 'to': st['to']})
            moves = await pg.evaluate(legal, ['parlor.rules.pyramid', 23, steps])
            pair = [m for m in moves if m['kind'] == 'pair']
        m = pair[0]
        await pg.locator(f'[data-pile="{m["from"]}"]').click(position={'x': 8, 'y': 8})
        await pg.locator(f'[data-pile="{m["to"]}"]').click(position={'x': 8, 'y': 8}); await settled(pg)
        discard = await pg.evaluate("""async ([steps]) => { const { createEngine } = await import('../js/engine.js'); const e = createEngine(window.Parlor, 'parlor.rules.pyramid'); let s = e.initial(23); for (const m of steps) s = e.apply(s, m); return s.foundation[0].length; }""", [steps + [{'from': m['from'], 'index': m['index'], 'to': m['to']}]])
        saved = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.game.pyramid')).moves.length")
        print('pyramid: king gone', gone == 0, '| pair', m['from'], '+', m['to'], '| saved moves', saved, '| discard', discard)
        assert gone == 0 and saved == len(steps) + 1 and discard == 3
        await pg.get_by_role('button', name='Menu').click(); await pg.get_by_role('button', name='How to play').click()
        assert await pg.locator('.pl-sheet-title').text_content() == 'How to play Pyramid'
        await pg.keyboard.press('Escape')
        await pg.goto(BASE); await pg.locator('.pl-tile').first.wait_for()
        tiles = await pg.locator('.pl-tile:not([aria-disabled])').all_text_contents()
        assert any('Pyramid' in t for t in tiles) and any('TriPeaks' in t for t in tiles), tiles
        print('errors', errs); assert not errs
        await b.close()

async def desk():
    # Mac trackpad / mouse: hover outline, two-finger click plays the card, two-finger swipe undoes
    # (and never navigates Back), pinch steps the card size; the input recorder logs it all.
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        ctx = await new_ctx(b, {'width':1280,'height':800})
        await ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        pg = await new_page(ctx); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'404.html')
        await pg.evaluate("localStorage.setItem('parlor.lab.v1', JSON.stringify({on:true,apply:false,v:{'rec.mode':'on'},tokens:{light:{},dark:{}},fonts:{}}))")
        await pg.goto(BASE+'freecell/?deal=617'); await board(pg)
        await pg.click('.pa-rec [data-act="toggle"]')
        c = await pg.locator('[data-pile="tableau.4"] > .pl-card').last.bounding_box()
        await pg.mouse.move(c['x']+20, c['y']+15); await pg.wait_for_timeout(50)
        hov = await pg.locator('.pa-hover').count()
        await pg.mouse.click(c['x']+20, c['y']+15, button='right'); await settled(pg)
        m1 = await pg.locator('.pl-stat-value').nth(1).text_content()
        for i in range(8): await pg.mouse.wheel(-20, 0)
        await pg.wait_for_timeout(350); await settled(pg)
        m2 = await pg.locator('.pl-stat-value').nth(1).text_content()
        await pg.keyboard.down('Control')
        for i in range(6): await pg.mouse.wheel(0, 15)
        await pg.keyboard.up('Control'); await pg.wait_for_timeout(300)
        size = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.settings.v1')).appearance.cardSize")
        await pg.click('.pa-rec [data-act="toggle"]'); await pg.click('.pa-rec [data-act="copy"]')
        log = await pg.evaluate("navigator.clipboard.readText()")
        kinds = {l.split('\t')[1] for l in log.splitlines() if not l.startswith('#') and '\t' in l}
        print('desk: hover', hov, '| right-click moves', m1, '| after swipe', m2, '| pinch →', size, '| still on', pg.url.split('/')[-2])
        print('recorded kinds', sorted(kinds))
        assert hov == 1 and m1 == '1' and m2 == '0' and size == 'large' and 'freecell' in pg.url
        assert {'MOVE', 'UNDO', 'right-click', 'gesture', 'pinch', 'wheel'} <= kinds and '# game parlor.rules.freecell · deal 617' in log
        # Lab → Controls → Two fingers: Move the card. Point at a card, two-finger move, stop: it drops.
        await pg.goto(BASE+'404.html')
        await pg.evaluate("localStorage.setItem('parlor.lab.v1', JSON.stringify({on:true,apply:false,v:{'rec.mode':'on','desk.twoFinger':'drag'},tokens:{light:{},dark:{}},fonts:{}}))")
        await pg.goto(BASE+'lab/'); await board(pg)
        c = await pg.locator('.lab-table [data-pile="tableau.0"] > .pl-card').last.bounding_box()
        cell = await pg.locator('.lab-table [data-pile="cell.0"]').bounding_box()
        n0 = await pg.locator('.lab-table [data-pile="tableau.0"] > .pl-card').count()
        await pg.mouse.move(c['x'] + 20, c['y'] + 12); await pg.wait_for_timeout(50)
        dx = (cell['x'] + cell['width'] / 2) - (c['x'] + 20); dy = (cell['y'] + cell['height'] / 2) - (c['y'] + 12)
        for i in range(10): await pg.mouse.wheel(-dx / 10, -dy / 10); await pg.wait_for_timeout(16)
        ghost = await pg.locator('.pa-ghost').count()
        await pg.wait_for_timeout(450); await settled(pg)
        n1 = await pg.locator('.lab-table [data-pile="tableau.0"] > .pl-card').count()
        print('two-finger drag: ghost while moving', ghost, '| column 1 cards', n0, '→', n1)
        assert ghost == 1 and n1 < n0
        print('errors', errs); assert not errs
        await b.close()

async def dwell():
    # Hover to click (Lab → Controls): rest on a card → its moves; rest on a move → made; rest on
    # Undo → pressed. Then the same with the on-screen trackpad's cursor.
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':1280,'height':800})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'404.html')
        await pg.evaluate("localStorage.setItem('parlor.lab.v1', JSON.stringify({on:true,apply:false,v:{'dwell.mode':'on','dwell.ms':300},tokens:{light:{},dark:{}},fonts:{}}))")
        await pg.goto(BASE+'lab/'); await board(pg)
        moves = lambda: pg.locator('.lab-table .pl-stat-value').nth(1).text_content()
        # The Lab deals at random, and an ace would go straight home: use a column that doesn't end in one.
        col = await pg.evaluate("[...Array(8).keys()].find(i => !/^ace/i.test([...document.querySelectorAll(`.lab-table [data-pile='tableau.${i}'] > .pl-card`)].pop().getAttribute('aria-label') || ''))")
        c = await pg.locator(f'.lab-table [data-pile="tableau.{col}"] > .pl-card').last.bounding_box()
        await pg.mouse.move(c['x'] + 20, c['y'] + 12, steps=3); await pg.wait_for_timeout(500)
        opts = await pg.locator('.pa-moves .pa-move-target').all_text_contents()
        o = await pg.locator('.pa-moves .pa-move-target').first.bounding_box()
        await pg.mouse.move(o['x'] + 20, o['y'] + o['height'] / 2, steps=3); await pg.wait_for_timeout(500); await settled(pg)
        m1 = await moves()
        u = await pg.locator('.lab-table button', has_text='Undo').bounding_box()
        await pg.mouse.move(u['x'] + 10, u['y'] + 10, steps=3); await pg.wait_for_timeout(500); await settled(pg)
        m2 = await moves()
        print('dwell: options', opts, '| moves after resting on the first', m1, '| after resting on Undo', m2)
        assert opts and int(m1) >= 1 and m2 == '0' and await pg.locator('.pa-moves.is-choices').count() == 0  # (a card sent home can set off auto-moves)
        # The click key: hover, press Space, no waiting (dwell time set long so only the key can fire).
        await pg.evaluate("localStorage.setItem('parlor.lab.v1', JSON.stringify({on:true,apply:false,v:{'dwell.mode':'key'},tokens:{light:{},dark:{}},fonts:{}}))")
        await pg.goto(BASE+'lab/'); await board(pg)
        # The Lab deals at random: use the first column whose bottom card has a move (a popup).
        for col in range(8):
            c = await pg.locator(f'.lab-table [data-pile="tableau.{col}"] > .pl-card').last.bounding_box()
            await pg.mouse.move(c['x'] + 20, c['y'] + 12, steps=3); await pg.wait_for_timeout(100)
            before = await pg.locator('.pa-moves.is-choices').count()
            await pg.keyboard.press(' '); await pg.wait_for_timeout(80)
            if await pg.locator('.pa-moves .pa-move-target').count(): break
            await pg.mouse.move(5, 5); await pg.wait_for_timeout(50)
        o = await pg.locator('.pa-moves .pa-move-target').first.bounding_box()
        await pg.mouse.move(o['x'] + 20, o['y'] + o['height'] / 2, steps=3); await pg.keyboard.press(' '); await settled(pg)
        mk = await moves()
        print('click key: popup before Space', before, '| moves after Space on a choice', mk)
        assert before == 0 and int(mk) >= 1
        # Positions from solved games: a column whose top two cards can both safely go home, a card that
        # could go home but isn't safe to send, and two or more free cells in use.
        found = await pg.evaluate("""async () => {
          const { createEngine } = await import('../js/engine.js');
          const e = createEngine(window.Parlor, 'parlor.rules.freecell');
          const all = (await (await fetch('../../tests/fixtures/solutions.json')).json()).solutions;
          const out = {};
          for (const key of Object.keys(all).filter((k) => all[k].moves && /^parlor\\.rules\\.freecell:\\d+$/.test(k))) {
            const deal = +key.split(':')[1]; let s = e.initial(deal); const moves = [];
            const save = () => JSON.stringify({ v: 1, rulesId: 'parlor.rules.freecell', deal, moves, undos: 0, elapsed: 1000, won: false });
            for (const m of all[key].moves) {
              moves.push({ from: m.from, index: m.index, to: m.to }); s = e.apply(s, m);
              // Before the auto-moves: two cards on one column that are both safe to send home.
              if (!out.chain) for (const pid of e.allPiles(s)) {
                const n = e.pile(s, pid).length;
                if (!pid.startsWith('tableau') || n < 3 || !e.safeHome(s, pid)) continue;
                const s2 = e.apply(s, { from: pid, index: n - 1, to: e.check(s, pid, n - 1, 'foundation.0').to });
                if (e.safeHome(s2, pid)) { out.chain = { pid, save: save() }; break; }
              }
              for (let a = e.nextAuto(s, 'safe'); a; a = e.nextAuto(s, 'safe')) { moves.push(a); s = e.apply(s, a); }
              if (e.isWon(s)) break;
              if (!out.unsafe) for (const pid of e.allPiles(s)) {
                const n = e.pile(s, pid).length;
                if (pid.startsWith('tableau') && n && e.check(s, pid, n - 1, 'foundation.0').ok && !e.safeHome(s, pid)) { out.unsafe = { pid, save: save() }; break; }
              }
              if (!out.cells) { const full = [0, 1, 2, 3].filter((c) => e.pile(s, 'cell.' + c).length);
                const pid = 'cell.' + full[0];
                if (full.length >= 2 && !e.check(s, pid, 0, 'foundation.0').ok && e.legalMoves(s).some((m) => m.from === pid)) out.cells = { pid, full: full.length, save: save() }; }
            }
          }
          return out;
        }""")
        assert {'chain', 'unsafe', 'cells'} <= set(found), found.keys()
        # Straight home: resting on a card that can safely go home with the card on it sends both, no
        # popup; one Undo brings both back. (Auto-moves off, or they'd have gone already.)
        save = found['chain']['save']
        await pg.evaluate("import('../js/boot.js').then(b => { const s = b.getSettings(); b.setSettings({ ...s, play: { ...s.play, autoMove: 'off' } }); })")
        await pg.evaluate("(s) => { localStorage.setItem('parlor.game.freecell', s); localStorage.setItem('parlor.lab.v1', JSON.stringify({on:true,apply:true,v:{'dwell.mode':'on','dwell.ms':300},tokens:{light:{},dark:{}},fonts:{}})); }", save)
        await pg.goto(BASE+'freecell/'); await board(pg); await pg.mouse.move(5, 5)
        col = pg.locator(f'[data-pile="{found["chain"]["pid"]}"] > .pl-card')
        h0 = await col.count()
        c = await col.nth(h0 - 2).bounding_box()
        await pg.mouse.move(c['x'] + 20, c['y'] + 10, steps=3); await pg.wait_for_timeout(500); await settled(pg)
        popup, h1 = await pg.locator('.pa-moves.is-choices').count(), await col.count()
        await pg.mouse.move(5, 5); await pg.get_by_role('button', name='Undo').click(); await settled(pg)
        h2 = await col.count()
        print('dwell home chain: popup', popup, '| column', h0, '→', h1, '| after one Undo', h2)
        assert popup == 0 and h1 == h0 - 2 and h2 == h0
        await pg.evaluate("import('../js/boot.js').then(b => { const s = b.getSettings(); b.setSettings({ ...s, play: { ...s.play, autoMove: 'safe' } }); })")
        # A card that can go home but isn't safe to send shows its moves instead; nothing goes by itself.
        # And a card in a free cell tilts alone, not with the other cells.
        await pg.goto(BASE+'404.html')
        await pg.evaluate("(s) => localStorage.setItem('parlor.game.freecell', s)", found['unsafe']['save'])
        await pg.goto(BASE+'freecell/'); await board(pg); await pg.mouse.move(5, 5)
        u0 = await pg.locator('.pl-stat-value').nth(1).text_content()
        c = await pg.locator(f'[data-pile="{found["unsafe"]["pid"]}"] > .pl-card').last.bounding_box()
        await pg.mouse.move(c['x'] + 20, c['y'] + 12, steps=3); await pg.wait_for_selector('.pa-moves.is-choices', timeout=2000)
        labels = await pg.locator('.pa-move-target').evaluate_all("els => els.map(e => e.getAttribute('aria-label'))")
        u1 = await pg.locator('.pl-stat-value').nth(1).text_content()
        print('dwell on an unsafe home card: moves', u0, '→', u1, '| offered', labels)
        assert u0 == u1 and any('Home' in x for x in labels)
        await pg.goto(BASE+'404.html')
        await pg.evaluate("(s) => localStorage.setItem('parlor.game.freecell', s)", found['cells']['save'])
        await pg.goto(BASE+'freecell/'); await board(pg); await pg.mouse.move(5, 5)
        c = await pg.locator(f'[data-pile="{found["cells"]["pid"]}"]').bounding_box()
        await pg.mouse.move(c['x'] + 20, c['y'] + 12, steps=3); await pg.wait_for_selector('.pa-moves.is-choices', timeout=2000)
        tilted = await pg.locator('.pl-card.pa-lifted').evaluate_all("els => els.map(e => e.dataset.pile)")
        print('dwell on a free cell:', found['cells']['full'], 'cells full | tilted', tilted)
        assert tilted == [found['cells']['pid']]
        await pg.goto(BASE+'404.html')
        await pg.evaluate("localStorage.removeItem('parlor.game.freecell')")
        # The on-screen trackpad's cursor hovers too: rest it on a card and the moves pop up.
        await pg.evaluate("localStorage.setItem('parlor.lab.v1', JSON.stringify({on:true,apply:false,v:{'dwell.mode':'on','dwell.ms':300,'trackpad.mode':'on'},tokens:{light:{},dark:{}},fonts:{}}))")
        await pg.goto(BASE+'lab/'); await board(pg); await pg.locator('.pa-trackpad').wait_for()
        await pg.mouse.move(5, 5)
        got = await pg.evaluate("""async () => {
          const pad = document.querySelector('.pa-trackpad'), r = pad.getBoundingClientRect();
          let fx = r.left + 40, fy = r.top + 40;
          const ev = (ty) => pad.dispatchEvent(new PointerEvent(ty, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', clientX: fx, clientY: fy, isPrimary: true }));
          const cur = () => { const m = /translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/.exec(document.querySelector('.pa-cursor').style.transform); return { x: +m[1], y: +m[2] }; };
          // The Lab deals at random: try columns until a bottom card with a move.
          for (let col = 1; col < 8; col++) {
            const c = [...document.querySelectorAll(`.lab-table [data-pile="tableau.${col}"] > .pl-card`)].pop().getBoundingClientRect();
            ev('pointerdown');
            for (let n = 0; n < 40; n++) { const p = cur(), dx = c.left + 12 - p.x, dy = c.top + 10 - p.y; if (Math.abs(dx) < 1.5 && Math.abs(dy) < 1.5) break; fx += dx / 4.4; fy += dy / 4.4; ev('pointermove'); }
            await new Promise((r) => setTimeout(r, 500));
            const n = document.querySelectorAll('.pa-moves .pa-move-target').length;
            ev('pointerup');
            if (n) return n;
          }
          return 0;
        }""")
        print('dwell with the on-screen trackpad: options', got)
        assert got > 0
        # Shipped in Settings: no Lab at all. Wait and key rows show only while it's on; a real game
        # (no LAB badge) opens a card's moves after the chosen wait.
        await pg.evaluate("localStorage.removeItem('parlor.lab.v1'); localStorage.removeItem('parlor.game.freecell')")
        await pg.goto(BASE+'freecell/?deal=1'); await board(pg); await pg.mouse.move(5, 5)
        await pg.get_by_role('button', name='Menu').click(); await pg.get_by_role('button', name='Settings').click()
        await section(pg, 'Controls')
        rows = lambda: pg.evaluate("['hoverWait','hoverKey'].map((k) => !document.getElementById('pl-set-play-' + k).closest('.pl-set-row').hidden)")
        off_rows = await rows()
        await pg.locator('[aria-labelledby="pl-set-play-hoverClick"]').get_by_role('radio', name='Rest').click()
        on_rows = await rows()
        await pg.locator('[aria-labelledby="pl-set-play-hoverWait"]').get_by_role('radio', name='0.3 s').click()
        saved = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.settings.v1')).play")
        await pg.get_by_role('button', name='Done').click(); await settled(pg)
        c = await pg.locator('[data-pile="tableau.0"] > .pl-card').last.bounding_box()
        await pg.mouse.move(c['x'] + 20, c['y'] + 12); await pg.wait_for_timeout(100)
        early = await pg.locator('.pa-moves.is-choices').count()
        await pg.wait_for_selector('.pa-moves.is-choices', timeout=2000)
        late = await pg.locator('.pa-moves.is-choices').count()
        lab_badge = await pg.evaluate("(localStorage.getItem('parlor.lab.v1') || '').includes('dwell') ? 1 : 0")
        print('dwell from Settings: rows off', off_rows, '| rows on', on_rows, '| saved', {k: saved.get(k) for k in ('hoverClick','hoverWait','hoverKey')}, '| popup at 0.1 s / later', early, late, '| LAB badge', lab_badge)
        assert off_rows == [False, False] and on_rows == [True, True] and saved['hoverClick'] == 'on' and saved['hoverWait'] == 300
        assert early == 0 and late == 1 and lab_badge == 0
        # Design H1: showing its moves tilts the card up; Esc sets it down.
        lifted = await pg.locator('.pl-card.pa-lifted').count()
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100)
        down = await pg.locator('.pl-card.pa-lifted').count() + await pg.locator('.pa-moves').count()
        print('tilt: cards up', lifted, '| after Esc', down)
        assert lifted >= 1 and down == 0
        # With Sound on, the card going up plays pick; setting it down plays nothing. Then the number
        # keys: hover shows the moves, 1 plays the first one, Cmd/Ctrl+1 stays the browser's.
        heard = lambda: pg.evaluate("import('../js/sound.js').then(x => x.heardSounds())")
        await pg.evaluate("import('../js/boot.js').then(b => { const s = b.getSettings(); b.setSettings({ ...s, sound: { ...s.sound, on: true } }); })")
        await pg.mouse.move(5, 5); await pg.wait_for_timeout(100)
        n0 = len(await heard())
        await pg.mouse.move(c['x'] + 20, c['y'] + 12); await pg.wait_for_selector('.pa-moves.is-choices', timeout=2000)
        up = (await heard())[n0:]
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(100)
        after_esc = (await heard())[n0:]
        await pg.mouse.move(5, 5); await pg.wait_for_timeout(100)
        await pg.mouse.move(c['x'] + 20, c['y'] + 12); await pg.wait_for_selector('.pa-moves.is-choices', timeout=2000)
        count = lambda: pg.locator('.pl-stat-value').nth(1).text_content()
        m0 = int(await count())
        await pg.keyboard.press('Control+1'); await pg.wait_for_timeout(100)
        m_ctrl = int(await count())
        await pg.keyboard.press('1'); await settled(pg)
        m1 = int(await count())
        print('hover: sounds going up', up, '| after Esc', after_esc, '| moves before / Ctrl+1 / 1:', m0, m_ctrl, m1)
        assert up == ['pick'] and after_esc == ['pick'] and m_ctrl == m0 and m1 > m0
        # Settings → Right-click a card → Show its moves: the hover popup, at once, with hover off.
        await pg.evaluate("localStorage.setItem('parlor.settings.v1', JSON.stringify({ ...JSON.parse(localStorage.getItem('parlor.settings.v1')), play: { ...JSON.parse(localStorage.getItem('parlor.settings.v1')).play, hoverClick: 'off', rightClick: 'moves' } })); localStorage.removeItem('parlor.game.freecell')")
        await pg.goto(BASE+'freecell/'); await board(pg); await pg.mouse.move(5, 5)
        c = await pg.locator('[data-pile="tableau.0"] > .pl-card').last.bounding_box()
        await pg.mouse.click(c['x'] + 20, c['y'] + 12, button='right'); await pg.wait_for_timeout(50)
        rc_opts = await pg.locator('.pa-move-target').all_text_contents()
        arrows = await pg.locator('.pa-moves.is-choices .pa-arrow').count()
        await pg.keyboard.press('1'); await settled(pg)
        rc_moves = int(await pg.locator('.pl-stat-value').nth(1).text_content())
        print('right-click shows moves as arrows:', arrows, 'arrows, targets', rc_opts, '| moves after pressing 1', rc_moves)
        assert rc_opts and rc_opts[0] == '1' and arrows == len(rc_opts) and rc_moves >= 1 and await pg.locator('.pa-moves').count() == 0
        # Hint: one brass arrow from the card to where it goes, gone with the hint.
        await pg.locator('.pl-bar-actions').get_by_role('button', name='Hint').click(); await pg.wait_for_timeout(120)
        hint_arrows = await pg.locator('.pa-moves.is-hint .pa-arrow').count()
        await pg.locator('.pl-bar-actions').get_by_role('button', name='Undo').click(); await settled(pg)
        hint_after = await pg.locator('.pa-moves.is-hint').count()
        print('hint arrow:', hint_arrows, '| after the next move', hint_after)
        assert hint_arrows == 1 and hint_after == 0
        print('errors', errs); assert not errs
        await b.close()

async def sound():
    # Settings → Sound: the switch shows Volume and plays a preview; moves, a refused tap, a hint and
    # undo each play their slot (sound.js keeps the last slots played; headless audio is silent).
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'freecell/?deal=1'); await board(pg)
        heard = lambda: pg.evaluate("import('../js/sound.js').then(x => x.heardSounds())")
        await pg.get_by_role('button', name='Menu').click()
        await pg.get_by_role('button', name='Settings').click()
        await section(pg, 'Sound')
        vol = pg.locator('#pl-set-sound-volume').locator('xpath=ancestor::*[contains(@class,"pl-set-row")][1]')
        hidden_before = await vol.is_hidden()
        await pg.get_by_role('switch', name='Sound').click()
        shown_after = await vol.is_visible()
        await pg.keyboard.press('Escape'); await pg.wait_for_selector('.pl-scrim', state='detached')
        await pg.locator('[data-pile="tableau.0"] > .pl-card').first.click(position={'x': 8, 'y': 6}); await pg.wait_for_timeout(300)
        await pg.locator('[data-pile="tableau.0"] > .pl-card').last.click()
        await pg.locator('[data-pile="cell.0"]').click(); await settled(pg)
        await pg.keyboard.press('h'); await pg.wait_for_timeout(100)
        await pg.keyboard.press('u'); await settled(pg)
        got = await heard()
        print('sound: volume hidden while off', hidden_before, '| shown when on', shown_after, '| heard', got)
        assert hidden_before and shown_after
        assert got[0] == 'home' and all(x in got for x in ['nope', 'pick', 'place', 'hint', 'undo'])
        # Off again: nothing more plays.
        n = len(got)
        await pg.evaluate("import('../js/boot.js').then(b => { const s = b.getSettings(); b.setSettings({ ...s, sound: { ...s.sound, on: false } }); })")
        await pg.keyboard.press('h'); await pg.wait_for_timeout(100)
        assert len(await heard()) == n
        print('errors', errs); assert not errs
        await b.close()

async def packs():
    # Packs you can add (site/js/packs.js): the template round-trips; a changed pack installs from a
    # file (Lab → Flags → Packs), joins the theme picker, dresses court cards, survives a reload,
    # plays its sounds; a zipped folder (deflated) with the same id replaces it; parlor.* ids are refused.
    import zipfile, io, base64
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':1280,'height':900})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'404.html')
        await pg.evaluate("localStorage.setItem('parlor.lab.v1', JSON.stringify({on:true,apply:false,v:{},tokens:{light:{},dark:{}},fonts:{}}))")
        await pg.goto(BASE+'lab/'); await board(pg)
        await pg.get_by_role('tab', name='Flags').click()
        info = await pg.evaluate("""async () => {
          const P = await import('../js/packs.js');
          const tpl = await P.buildTemplate(['readme'], { pack: 'My pack', deck: 'My deck', felt: 'My felt' });
          const files = await P.readZip(await tpl.arrayBuffer());
          const r = await P.readPack(tpl);
          // Change it the way a player would: new id and name, the back picture as the jack, a bad felt file.
          const pack = JSON.parse(new TextDecoder().decode(files['pack.json']));
          Object.assign(pack, { id: 'my.pack.kitchen', name: 'Kitchen table' });
          pack.media.images.jack = 'images/back.png';
          pack.media.images.felt = 'images/felt.svg';
          const entries = Object.entries(files).filter(([k]) => k !== 'pack.json').map(([path, data]) => ({ path, data }));
          entries.push({ path: 'pack.json', data: new TextEncoder().encode(JSON.stringify(pack)) });
          entries.push({ path: 'images/felt.svg', data: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
          const blob = P.writeZip(entries);
          const u = new Uint8Array(await blob.arrayBuffer()); let bin = '';
          for (let i = 0; i < u.length; i += 32768) bin += String.fromCharCode(...u.subarray(i, i + 32768));
          const b64 = btoa(bin);
          let refused = null;
          try { await P.readPack(new TextEncoder().encode(JSON.stringify({ kind: 'pack', id: 'parlor.pack.mine', definitions: [] })).buffer); } catch (e) { refused = e.key; }
          return { names: Object.keys(files).sort(), warnings: r.warnings.length, sounds: Object.keys(r.pack.media.sounds).length,
                   images: Object.keys(r.pack.media.images), b64, refused };
        }""")
        print('template:', info['names'], '| warnings', info['warnings'], '| sounds', info['sounds'], '| images', info['images'], '| parlor id', info['refused'])
        assert 'pack.json' in info['names'] and 'README.txt' in info['names'] and 'sounds/home.wav' in info['names'] and 'images/court-guide.png' in info['names']
        assert info['warnings'] == 0 and info['sounds'] == 10 and info['images'] == ['back', 'felt'] and info['refused'] == 'packs.err.parlorId'
        await pg.locator('#lab-pack-file').set_input_files({'name': 'kitchen.parlor', 'mimeType': 'application/zip', 'buffer': base64.b64decode(info['b64'])})
        await pg.wait_for_selector('[data-pack="my.pack.kitchen"]')
        note = await pg.locator('.pl-toast, .pa-toast').last.text_content()
        print('added:', note)
        assert 'felt.svg' in note
        # In a game: pick it in Settings → Theme packs; court cards show the picture.
        await pg.goto(BASE+'freecell/?deal=1'); await board(pg)
        await pg.get_by_role('button', name='Menu').click()
        await pg.get_by_role('button', name='Settings').click()
        await section(pg, 'Look')
        await pg.locator('.pa-theme', has_text='Kitchen table').click()
        await pg.keyboard.press('Escape'); await pg.wait_for_selector('.pl-scrim', state='detached')
        look = lambda: pg.evaluate("""() => ({ deck: document.documentElement.dataset.deck,
          court: getComputedStyle(document.querySelector('.pl-board .pl-card[data-rank="J"] .pl-court')).backgroundImage.includes('blob:') })""")
        l1 = await look()
        await pg.reload(); await board(pg)
        l2 = await look()
        print('in a game:', l1, '| after reload', l2)
        assert l1 == {'deck': 'my.pack.kitchen.deck', 'court': True} and l2 == l1
        # Sound on: the pack's recordings take over its slots.
        await pg.evaluate("import('../js/boot.js').then(b => { const s = b.getSettings(); b.setSettings({ ...s, sound: { ...s.sound, on: true } }); })")
        await pg.wait_for_function("import('../js/sound.js').then(x => x.recordedSlots().length === 10)", timeout=10000)
        # A zipped folder, deflated (what a computer's zip makes), same id: replaces the pack.
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('Kitchen/pack.json', json.dumps({'kind': 'pack', 'id': 'my.pack.kitchen', 'name': 'Kitchen v2', 'definitions': [], 'media': {}}))
            z.writestr('__MACOSX/Kitchen/._pack.json', 'x')
        await pg.goto(BASE+'lab/'); await board(pg)
        await pg.get_by_role('tab', name='Flags').click()
        await pg.locator('#lab-pack-file').set_input_files({'name': 'Kitchen.zip', 'mimeType': 'application/zip', 'buffer': buf.getvalue()})
        await pg.wait_for_selector('[data-pack="my.pack.kitchen"]:has-text("Kitchen v2")')
        n = await pg.locator('[data-pack]').count()
        print('replaced: packs listed', n)
        assert n == 1
        print('errors', errs); assert not errs
        await b.close()

async def packscreens():
    # The pack screens: Settings → Theme packs → Add a pack → check sheet → Add pack (and used);
    # How it works → Your packs → Remove; a ?pack= link → "A friend sent a pack" → Add and use it.
    import zipfile, io
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('pack.json', json.dumps({'kind': 'pack', 'id': 'my.pack.porch', 'name': 'Porch', 'author': {'name': 'Sam'},
            'definitions': [{'kind': 'table', 'id': 'x', 'felt': {'light': '#5c4630', 'dark': '#3d2e20'}}], 'media': {'images': {'felt': 'images/felt.webp'}}}))
    data = buf.getvalue()
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'freecell/?deal=1'); await board(pg)
        await pg.get_by_role('button', name='Menu').click()
        await pg.get_by_role('button', name='Settings').click()
        await section(pg, 'Look')
        async with pg.expect_file_chooser() as fc:
            await pg.locator('.pa-theme-add').click()
        await (await fc.value).set_files({'name': 'porch.parlor', 'mimeType': 'application/zip', 'buffer': data})
        sheet = pg.locator('.pa-pack-sheet')
        await sheet.wait_for()
        title = await sheet.locator('.pl-sheet-title').text_content()
        meta = await sheet.locator('.pa-pack-meta').text_content()
        warn = await sheet.locator('.pa-pack-warn').text_content()
        await sheet.get_by_role('button', name='Add pack').click()
        await pg.wait_for_selector('.pa-pack-sheet', state='detached')
        table = await pg.evaluate("document.documentElement.dataset.table")
        tile = await pg.locator('.pa-theme', has_text='Porch').locator('.pa-theme-yours').count()
        print('add from file:', title, '|', meta, '|', warn, '| table', table, '| tile marked yours', tile)
        assert title == 'Add Porch?' and 'by Sam' in meta and 'felt.webp is missing' in warn and table == 'my.pack.porch.table' and tile == 1
        # How it works → Your packs → Remove.
        await pg.get_by_role('button', name='Template and your packs').click()
        mk = pg.locator('.pa-pack-sheet')
        steps = await mk.locator('.pa-step').count()
        listed = await mk.locator('[data-pack="my.pack.porch"]').count()
        await mk.locator('[data-pack="my.pack.porch"]').get_by_role('button', name='Remove').click()
        await pg.wait_for_selector('.pa-pack-sheet [data-pack="my.pack.porch"]', state='detached')
        after = await pg.evaluate("document.documentElement.dataset.table")
        print('make a pack: steps', steps, '| listed', listed, '| table after remove', after)
        assert steps == 3 and listed == 1 and after == 'parlor.table.baize'
        # A link: ?pack=… offers it, and the address is tidied.
        await pg.context.route(lambda u: u.endswith('/porch.parlor') and '?' not in u, lambda r: r.fulfill(status=200, body=data, headers={'content-type': 'application/zip', 'access-control-allow-origin': '*'}))
        await pg.goto(BASE+'freecell/?deal=1&pack=' + BASE + 'porch.parlor'); await board(pg)
        link = pg.locator('.pa-pack-sheet')
        await link.wait_for()
        kicker = await link.locator('.pa-pack-kicker').text_content()
        await link.get_by_role('button', name='Add and use it').click()
        await pg.wait_for_selector('.pa-pack-sheet', state='detached')
        url = pg.url; table = await pg.evaluate("document.documentElement.dataset.table")
        print('from a link:', kicker, '| address', url, '| table', table)
        assert kicker == 'A friend sent a pack' and 'pack=' not in url and 'deal=1' in url and table == 'my.pack.porch.table'
        print('errors', errs); assert not errs
        await b.close()

async def create():
    # The pack maker (/create/): a doodled back, a pattern on the felt, doodled court faces, a photo
    # back, a recorded sound (Chrome's fake mic), then Use this pack.
    import base64
    async with async_playwright() as p:
        args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']
        b = await (p.chromium.launch(executable_path=CHROME, args=args) if CHROME else p.chromium.launch(args=args))
        ctx = await new_ctx(b, {'width':390,'height':844})
        await ctx.grant_permissions(['microphone'])
        pg = await new_page(ctx); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'create/')
        await pg.wait_for_selector('.pa-make-title')
        title = await pg.locator('.pa-make-title').text_content()
        row = lambda name: pg.locator('.pa-make-row', has_text=name)
        # Card back → Doodle → Surprise me → Use this back.
        await row('Card back').click()
        await pg.get_by_role('tab', name='Doodle').click()
        await pg.get_by_role('button', name='Surprise me').click()
        await pg.get_by_role('button', name='Use this back').click()
        await pg.wait_for_selector('.pa-make-row:has-text("Card back"):has-text("Yours")')
        # Card back → Pattern → Dots, on the felt too.
        await row('Card back').click()
        await pg.get_by_role('tab', name='Pattern').click()
        await pg.get_by_role('button', name='Dots').click()
        await pg.get_by_role('switch', name='Use it on the felt too').click()
        await pg.get_by_role('button', name='Use this back').click()
        await pg.wait_for_selector('.pa-make-row:has-text("Felt"):has-text("Yours")')
        # Court cards → Doodle → Cat → Use for court cards.
        await row('Court cards').click()
        await pg.get_by_role('tab', name='Doodle').click()
        await pg.get_by_role('button', name='Cat').click()
        await pg.get_by_role('button', name='Use for court cards').click()
        await pg.wait_for_selector('.pa-make-row:has-text("3 of 3 are yours")')
        # Felt → Pattern (pixel art on every picture), and one court card's own doodle.
        await row('Felt').click()
        await pg.get_by_role('tab', name='Pattern').click()
        await pg.get_by_role('button', name='Bold').click()
        await pg.get_by_role('button', name='Use this felt').click()
        await pg.wait_for_selector('.pa-make-row:has-text("Felt"):has-text("Yours")')
        await row('Court cards').click()
        await pg.get_by_role('tab', name='Photos').click()
        await pg.get_by_role('button', name='Picture for the Jack').click()
        await pg.locator('.pa-pack-sheet').get_by_role('tab', name='Doodle').click()
        await pg.locator('.pa-pack-sheet').get_by_role('button', name='Robot').click()
        await pg.locator('.pa-pack-sheet').get_by_role('button', name='Use this').click()
        await pg.wait_for_selector('.pa-pack-sheet', state='detached')
        await pg.wait_for_selector('.pa-court-slot img')
        await pg.get_by_role('button', name='Done').click()
        # A photo back: choose a picture, keep the default crop.
        png = await pg.evaluate("""async () => { const c = document.createElement('canvas'); c.width = 400; c.height = 300; const g = c.getContext('2d');
          g.fillStyle = '#2d6a8f'; g.fillRect(0, 0, 400, 300); g.fillStyle = '#e8b04a'; g.fillRect(100, 50, 200, 200);
          const u = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); }""")
        await row('Card back').click()
        await pg.get_by_role('tab', name='Photo').click()
        async with pg.expect_file_chooser() as fc:
            await pg.get_by_role('button', name='Choose photo').click()
        await (await fc.value).set_files({'name': 'photo.png', 'mimeType': 'image/png', 'buffer': base64.b64decode(png)})
        await pg.wait_for_selector('.pa-crop.has-photo')
        await pg.get_by_role('button', name='Use this back').click()
        await pg.wait_for_selector('.pa-make-row:has-text("Card back")')
        back_type = await pg.evaluate("""async () => { const P = await import('../js/packs.js'); const p = P.userPacks()[0]; const g = P.getPack(p.id);
          return g.files[g.pack.media.images.back].type; }""")
        # Sounds → record Place with the fake mic → Save 1 take.
        await row('Sounds').click()
        await pg.locator('[data-slot="place"]').get_by_role('button', name='Record Place').click()
        await pg.get_by_role('button', name='Record a take', exact=True).click()
        await pg.wait_for_selector('button:has-text("Save 1 take")', timeout=8000)
        await pg.get_by_role('button', name='Save 1 take').click()
        await pg.wait_for_selector('[data-slot="place"]:has-text("1 take · yours")')
        packs = await pg.evaluate("import('../js/packs.js').then(P => P.userPacks().map(p => ({ id: p.id, media: P.getPack(p.id).pack.media })))")
        media = packs[0]['media']
        print('create:', title, '| images', sorted(media['images']), '| back', back_type, '| sounds', sorted(media['sounds']), '| packs', len(packs))
        assert title == 'New pack' and len(packs) == 1 and sorted(media['images']) == ['back', 'felt', 'jack', 'king', 'queen'] and back_type == 'image/jpeg' and media['sounds'] == {'place': media['sounds']['place']}
        # Back to the pack, Use this pack: the launcher, dressed in it.
        await pg.get_by_role('button', name='Done').click()
        await pg.get_by_role('button', name='Use this pack').click()
        await pg.wait_for_url('**/site/')
        await pg.wait_for_load_state('load')
        deck = await pg.evaluate("JSON.parse(localStorage.getItem('parlor.settings.v1') || localStorage.getItem('parlor.settings') || '{}').appearance?.deck || document.documentElement.dataset.deck")
        tile = await pg.locator('.pa-tile-workshop .pl-tile-meta').text_content()
        await pg.locator('.pa-tile-workshop').click()
        await pg.wait_for_selector('.pa-make-title')
        print('used:', deck, '| Workshop tile:', tile, '→', pg.url.split('/site/')[1])
        assert deck == packs[0]['id'] + '.deck' and tile.startswith('1 pack of yours') and pg.url.endswith('/create/')
        print('errors', errs); assert not errs
        await b.close()

async def settingsnav():
    # Settings home: questions set several rows, quick switches, every row still on a section page,
    # Back. The game menu's quick settings; Trackpad on puts Undo · Hint · Menu in the pad (T1).
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE+'freecell/?deal=1'); await board(pg)
        await pg.get_by_role('button', name='Menu').click()
        quick = await pg.locator('.pa-menu-quick .pa-quick-label').all_text_contents()
        await pg.get_by_role('button', name='All settings').click()
        ids = await pg.evaluate("[...document.querySelectorAll('.pl-settings [id^=\"pl-set-\"]')].map(e => e.id).sort()")
        placed = await pg.evaluate("[...document.querySelectorAll('.pl-settings .pl-set-label')].every(e => e.closest('.pa-set-page'))")
        await pg.get_by_role('button', name='Lying down').click()
        await pg.get_by_role('button', name='Hints + next cards').click()
        st = lambda: pg.evaluate("import('../js/boot.js').then(b => { const s = b.getSettings(); return [s.appearance.tablePosition, s.play.hints, s.play.nextCards, s.play.autoMove]; })")
        after_q = await st()
        pressed = await pg.locator('.pa-pill[aria-pressed="true"]').all_text_contents()
        # Every page, and Back.
        pages = {}
        for name in ['Look', 'Controls', 'Where you play', 'Help', 'Sound', 'Games', 'Your data']:
            await section(pg, name)
            pages[name] = await pg.locator('.pa-set-page:not([hidden]) .pl-set-row, .pa-set-page:not([hidden]) .pl-set-group').count()
            title = await pg.locator('.pl-settings .pl-sheet-title').text_content()
            assert title == name, title
            await pg.get_by_role('button', name='Back to Settings').click()
        print('settings: menu quick', quick, '| rows', len(ids), '| after questions', after_q, '| picked', pressed, '| pages', pages)
        assert quick == ['Easy to read', 'Trackpad', 'Low table', 'Sound', 'Rank colors', 'E-ink mode']
        # E-ink mode: the Look chip turns it on → white felt, motion reduced; off again.
        await pg.locator('.pa-set-home .pa-pill', has_text='E-ink mode').click()
        ink = await pg.evaluate("[document.documentElement.hasAttribute('data-ink'), getComputedStyle(document.documentElement).getPropertyValue('--felt').trim(), document.documentElement.classList.contains('pl-reduce-motion'), document.documentElement.hasAttribute('data-ink-steps')]")
        await pg.locator('.pa-set-home .pa-pill', has_text='E-ink mode').click()
        ink_off = await pg.evaluate("document.documentElement.hasAttribute('data-ink')")
        print('settings: e-ink mode', ink, 'off again', not ink_off)
        assert ink == [True, '#ffffff', True, True] and not ink_off
        assert len(ids) == 32 and placed and after_q == ['low', True, True, 'safe'] and 'Lying down' in pressed and 'Hints + next cards' in pressed
        assert all(n > 0 for n in pages.values())
        # The quick switch: Trackpad on → the pad holds the game's buttons, the bar keeps title and stats.
        await pg.locator('.pa-set-home .pa-quick-row', has_text='Trackpad').get_by_role('switch').click()
        await pg.keyboard.press('Escape'); await pg.wait_for_selector('.pl-scrim', state='detached')
        pad = await pg.locator('.pa-trackpad .pa-pad-btn:visible').all_text_contents()
        bar = await pg.locator('.pl-bar-actions').is_visible()
        await pg.locator('.pa-pad-btn:visible', has_text='Menu').click()
        menu = await pg.locator('.pl-sheet-title').text_content()
        print('trackpad controller: pad buttons', pad, '| bar buttons showing', bar, '| pad Menu opens', menu)
        assert pad == ['Undo', 'Restart', 'Hint', 'Menu'] and not bar and menu == 'Menu'
        # A small phone on its side: the bar is a rail beside the cards and the whole table fits the
        # height (table.js → fitHeight). Easy to read (bigger corners, wider fan) still fits; Left-handed
        # puts the rail on the left.
        fit_js = """() => { const b = document.querySelector('.pl-board'), r = document.querySelector('.pl-bar').getBoundingClientRect();
          let low = 0; for (const c of b.querySelectorAll('.pl-card')) low = Math.max(low, c.getBoundingClientRect().bottom);
          const t = [...b.querySelectorAll(':scope > [data-pile^="tableau"]')].map((x) => x.getBoundingClientRect());
          const br = b.getBoundingClientRect(); return { w: Math.round(b.querySelector('.pl-card').getBoundingClientRect().width), gap: Math.round(t[1].left - t[0].right), fits: low <= innerHeight + 0.5,
            side: r.left >= br.right - 0.5 ? 'right' : r.right <= br.left + 0.5 ? 'left' : 'above', large: document.documentElement.classList.contains('pl-large-index') }; }"""
        for vw in [(667, 375), (812, 375)]:
            lp = await new_page(await new_ctx(b, {'width': vw[0], 'height': vw[1]}))
            lp.on('pageerror', lambda e: errs.append(str(e)))
            await lp.goto(BASE+'freecell/?deal=1'); await board(lp); await settled(lp)
            plain = await lp.evaluate(fit_js)
            await lp.get_by_role('button', name='Menu').click()
            await lp.locator('.pa-menu-quick .pa-quick-row', has_text='Easy to read').get_by_role('switch').click()
            await lp.keyboard.press('Escape'); await lp.wait_for_selector('.pl-scrim', state='detached'); await settled(lp)
            easy = await lp.evaluate(fit_js)
            await lp.evaluate("import('../js/boot.js').then(m => { const s = m.getSettings(); m.setSettings({ ...s, play: { ...s.play, leftHanded: true } }); })")
            await lp.wait_for_timeout(200)
            left = await lp.evaluate(fit_js)
            print('sideways', vw, '| plain', plain, '| easy to read', easy, '| left-handed rail', left['side'])
            assert plain['fits'] and plain['side'] == 'right' and plain['w'] >= 48
            # Sideways the height sets the card size, so the columns keep their usual 12px gaps (fitHeight).
            assert easy['fits'] and easy['large'] and easy['gap'] >= 12 and plain['gap'] >= 12 and left['side'] == 'left'
            # Trackpad on: a pad each side of the cards, one cursor. Undo/Restart left, Hint/Menu right;
            # a finger on the right pad moves the cursor; its Menu opens the menu.
            await lp.evaluate("import('../js/boot.js').then(m => { const s = m.getSettings(); m.setSettings({ ...s, play: { ...s.play, leftHanded: false, trackpad: true } }); })")
            await lp.wait_for_timeout(100); await lp.reload(); await board(lp); await settled(lp)
            split = await lp.evaluate("""() => { const R = (s) => document.querySelector(s).getBoundingClientRect(), b = R('.pl-board'), l = R('.pa-trackpad:not(.pa-pad-side)'), r = R('.pa-pad-side');
              const vis = (s) => [...document.querySelectorAll(s + ' .pa-pad-btn')].filter((x) => x.offsetParent).map((x) => x.textContent);
              return { sides: l.right <= b.left && r.left >= b.right, left: vis('.pa-trackpad:not(.pa-pad-side)'), right: vis('.pa-pad-side') }; }""")
            fit = await lp.evaluate(fit_js)
            cur = lambda: lp.evaluate("document.querySelector('.pa-cursor').style.transform")
            c0 = await cur(); rp = await lp.locator('.pa-pad-side').bounding_box()
            await lp.mouse.move(rp['x'] + rp['width'] / 2, rp['y'] + 30); await lp.mouse.down()
            await lp.mouse.move(rp['x'] + rp['width'] / 2 - 30, rp['y'] + 60, steps=4); await lp.mouse.up()
            c1 = await cur()
            await lp.locator('.pa-pad-side .pa-pad-btn', has_text='Menu').click()
            opened = await lp.locator('.pl-sheet-title').text_content()
            print('sideways trackpad', vw, split, '| fits', fit['fits'], fit['w'], '| right pad steers', c0 != c1, '| its Menu opens', opened)
            assert split == {'sides': True, 'left': ['Undo', 'Restart'], 'right': ['Hint', 'Menu']} or split == {'sides': True, 'left': ['Undo'], 'right': ['Hint', 'Menu']}
            assert fit['fits'] and c0 != c1 and opened == 'Menu'
            await lp.context.close()
        # Fill the screen: on a laptop the bar becomes the side rail and cards grow past 112px; on an iPad on
        # its side the bar stays on top (it runs out of width first) but cards still grow; gaps never under 4px.
        fill_js = """() => { const b = document.querySelector('.pl-board'), r = document.querySelector('.pl-bar').getBoundingClientRect();
          let low = 0; for (const c of b.querySelectorAll('.pl-card')) low = Math.max(low, c.getBoundingClientRect().bottom);
          return { side: document.documentElement.hasAttribute('data-side'), w: Math.round(b.querySelector('.pl-card').getBoundingClientRect().width),
            gap: parseFloat(getComputedStyle(b).columnGap), rail: r.left >= b.getBoundingClientRect().right - 1, fits: low <= innerHeight + 0.5 }; }"""
        filled = {}
        for vw in [(1280, 800), (1180, 820), (390, 844)]:
            fp = await new_page(await new_ctx(b, {'width': vw[0], 'height': vw[1]}))
            fp.on('pageerror', lambda e: errs.append(str(e)))
            await fp.goto(BASE+'freecell/?deal=1'); await board(fp); await settled(fp)
            off = await fp.evaluate(fill_js)
            await fp.get_by_role('button', name='Menu').click(); await fp.get_by_role('button', name='All settings').click()
            await section(fp, 'Where you play')
            await fp.locator('.pa-set-page:not([hidden]) .pl-set-row', has_text='Fill the screen').get_by_role('switch').click()
            await fp.keyboard.press('Escape'); await fp.wait_for_selector('.pl-scrim', state='detached'); await settled(fp)
            filled[vw] = (off, await fp.evaluate(fill_js))
            await fp.context.close()
        print('fill the screen (off, on):', filled)
        (o1, f1), (o2, f2), (o3, f3) = filled.values()
        assert not o1['side'] and f1['side'] and f1['rail'] and f1['w'] > o1['w'] and f1['fits']
        assert not f2['side'] and f2['w'] > o2['w'] and f2['fits']
        assert f3['gap'] >= 4 and f3['w'] >= o3['w'] and f3['fits']
        print('errors', errs); assert not errs
        await b.close()

async def toss():
    # Card Toss: flick ten cards (timed touch moves, so speed is read as it is from a finger), the end
    # panel, the best score and its tile, a changed feel not counting, the keyboard, and the trackpad.
    flick_js = r"""
      window.__flick = async (el, id, at, speed, angle = 0, ms = 110) => {
        let { x, y } = at; const ev = (type) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }));
        ev('pointerdown'); const t0 = performance.now(); let last = t0;
        while (last - t0 < ms) { await new Promise((r) => setTimeout(r, 8)); const n = performance.now(), d = n - last; x += Math.sin(angle) * speed * d; y -= Math.cos(angle) * speed * d; last = n; ev('pointermove'); }
        ev('pointerup');
      };
      window.__throw = (speed, angle) => { const s = document.querySelector('.pa-toss-stage'), r = s.getBoundingClientRect(); return __flick(s, 5, { x: r.left + r.width / 2, y: r.bottom - 120 }, speed, angle); }; 0"""
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE); await pg.locator('.pl-tile', has_text='Card Toss').click()
        stat = lambda i: pg.locator('.pl-stat-value').nth(i).text_content()
        await pg.locator('.pa-toss-card:not([hidden])').wait_for(); await pg.evaluate(flick_js)
        # A slow lift and a flick down keep the card.
        await pg.evaluate("__throw(0.1)"); await pg.evaluate("__throw(1.7, Math.PI)")
        kept = await stat(1)
        # With Trackpad off, a click holds nothing.
        await pg.locator('.pa-toss-stage').click(position={'x': 180, 'y': 500}); await pg.wait_for_timeout(100)
        assert await pg.locator('.pa-toss-card .is-selected').count() == 0 and await stat(1) == '10'
        # Nine good flicks and a wild one.
        for i in range(10):
            await pg.evaluate("([s, a]) => __throw(s, a)", [1.7, 1.0 if i == 4 else 0.0]); await pg.wait_for_timeout(120)
        await pg.locator('.pa-toss-end:not([hidden])').wait_for(timeout=15000)
        n = int(await stat(0)); left = await stat(1); best = await stat(2)
        score = await pg.locator('.pa-toss-score').text_content(); dots = await pg.locator('.pa-toss-dots .is-in').count()
        print('toss: kept', kept, '| score', score, '| dots', dots, '| best', best)
        assert kept == '10' and left == '0' and 7 <= n <= 9 and score == f'{n} of 10' and dots == n and best == str(n)
        # Again, after a reload the best is still there, and the tile shows it.
        await pg.get_by_role('button', name='Again').last.click()
        assert await stat(0) == '0' and await pg.locator('.pa-toss-end').is_hidden()
        await pg.reload(); await pg.locator('.pa-toss-card:not([hidden])').wait_for(); await pg.evaluate(flick_js)
        assert await stat(2) == str(n)
        # Keyboard: hold Space, let go.
        await pg.locator('.pa-toss-stage').focus(); await pg.keyboard.press('ArrowLeft')
        await pg.keyboard.down('Space'); await pg.wait_for_timeout(300); meter = await pg.locator('.pa-toss-meter').is_visible(); await pg.keyboard.up('Space')
        assert meter and await stat(1) == '9'
        # Trackpad: the cursor waits on the card; tap, then touch and flick; it comes back for the next.
        await pg.get_by_role('button', name='Menu').click()
        await pg.locator('.pa-quick-row', has_text='Trackpad').get_by_role('switch').click()
        await pg.keyboard.press('Escape'); await pg.wait_for_selector('.pl-scrim', state='detached'); await pg.wait_for_timeout(150)
        cur = "(() => { const m = /translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/.exec(document.querySelector('.pa-cursor').style.transform), r = document.querySelector('.pa-toss-stage').getBoundingClientRect(); return [(m[1] - r.left) / r.width, (m[2] - r.top) / r.height]; })()"
        c0 = await pg.evaluate(cur)
        for _ in range(2):
            await pg.evaluate("""async () => { const pad = document.querySelector('.pa-trackpad'), r = pad.getBoundingClientRect(), at = { x: r.left + r.width / 2, y: r.bottom - 90 };
              await __flick(pad, 1, at, 0, 0, 30); await new Promise((f) => setTimeout(f, 60)); await __flick(pad, 1, at, 1.7); }""")
            await pg.wait_for_timeout(250)
        c1 = await pg.evaluate(cur); left = await stat(1)
        print('toss: trackpad left', left, '| cursor', c0, c1)
        assert left == '7' and 0.45 < c0[0] < 0.55 and 0.6 < c0[1] < 0.95 and abs(c0[1] - c1[1]) < 0.02
        # Tap to hold: a swipe with nothing held only steers; a tap picks the card up (and a second puts
        # it down); then a plain flick throws, with no second touch.
        pad_js = "async ([speed, ms]) => { const pad = document.querySelector('.pa-trackpad'), r = pad.getBoundingClientRect(); await __flick(pad, 1, { x: r.left + r.width / 2, y: r.bottom - 90 }, speed, 0, ms); }"
        lifted = lambda: pg.locator('.pa-toss-card .pl-card.is-selected').count()
        async def pad_do(speed, ms=110): await pg.evaluate(pad_js, [speed, ms]); await pg.wait_for_timeout(500)
        await pad_do(1.7); steered = await stat(1)
        await pad_do(0, 30); h1 = await lifted()
        await pad_do(0, 30); h2 = await lifted()
        await pad_do(0, 30); await pad_do(0.1); slow = await stat(1); h3 = await lifted()
        await pad_do(1.7); thrown = await stat(1); h4 = await lifted()
        print('toss: pad steer', steered, '| held', h1, h2, h3, h4, '| slow', slow, '| thrown', thrown)
        assert [steered, slow, thrown] == ['7', '7', '6'] and [h1, h2, h3, h4] == [1, 0, 1, 0]
        # The pad's buttons, and a changed feel: the round says so and no best is kept.
        assert await pg.locator('.pa-pad-btn').all_text_contents() == ['Again', 'Menu']
        await pg.locator('.pa-pad-btn', has_text='Menu').click()
        await pg.get_by_role('button', name='Adjust the feel').click()
        await pg.locator('.pa-toss-knob input').nth(3).fill('100')
        sub = await pg.locator('.pl-bar-deal').text_content()
        await pg.locator('.pa-toss-feel').get_by_role('button', name='Done').click()
        await pg.locator('.pa-pad-btn', has_text='Again').click()
        for i in range(10): await pg.evaluate("__throw(1.7, 0)"); await pg.wait_for_timeout(60)
        await pg.locator('.pa-toss-end:not([hidden])').wait_for(timeout=15000)
        note = await pg.locator('.pa-toss-end p').text_content(); kept_best = await stat(2)
        print('toss: feel', sub, '|', await stat(0), 'in |', note)
        assert 'your feel' in sub and kept_best == str(n)
        await pg.goto(BASE); tile = await pg.locator('.pl-tile', has_text='Card Toss').text_content()
        assert f'Best: {n} of 10' in tile, tile
        print('errors', errs); assert not errs
        await b.close()

async def home():
    # Home → Edit: tap tiles to hide them (FreeCell only), Move up / Move down, kept across a reload,
    # Put back as it was restores the sections.
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        pg = await new_page(await new_ctx(b, {'width':390,'height':844})); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE); await pg.wait_for_selector('.pl-tile')
        titles = lambda: pg.locator('.pl-tile-title').all_text_contents()
        tile = lambda name: pg.locator('.pl-tile', has=pg.locator('.pl-tile-title', has_text=name)).first
        start = await titles()
        await pg.get_by_role('button', name='Edit').click()
        for name in [n for n in start if n != 'FreeCell']: await tile(name).click()
        badges = await pg.locator('.pl-tile-badge').all_text_contents()
        await pg.get_by_role('button', name='Done').click()
        only = await titles()
        sections = await pg.evaluate("[...document.querySelectorAll('main section')].filter(s => !s.hidden).length")
        await pg.reload(); await pg.wait_for_selector('.pl-tile'); kept = await titles()
        await pg.get_by_role('button', name='Edit').click()
        await tile('Daily').click(); await pg.get_by_role('button', name='Move Daily down').click()
        await pg.get_by_role('button', name='Done').click(); moved = await titles()
        await pg.get_by_role('button', name='Edit').click(); await pg.get_by_role('button', name='Put back as it was').click()
        await pg.get_by_role('button', name='Done').click()
        back = await titles(); heads = await pg.locator('main section:not([hidden]) h2:not([hidden])').all_text_contents()
        print('home: hidden all but FreeCell', only, '| sections', sections, '| after reload', kept, '| Daily moved down', moved, '| put back', len(back), heads)
        assert only == ['FreeCell'] and sections == 1 and kept == ['FreeCell'] and badges.count('Shown') == 1
        assert moved == ['FreeCell', 'Daily'] and back == start and heads == ['Today', 'Games', 'Make your own']
        print('errors', errs); assert not errs
        await b.close()

# A page around the game, as another site page would be (site/js/shared.js). What happens in one is passed on by the test.
TABLE_HTML = """<!doctype html><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><script>
const q = new URLSearchParams(location.search);
window.said = [];
window.parlorTable = { big: q.has('big'), start: null, ready(t) { window.table = t; }, won() { said.push('won'); return q.has('quiet'); },
  changed(g) { tellOthers('follow', g); }, held(cards) { tellOthers('point', cards.length ? [{ name: 'Ana', colour: '#ff6a2b', cards }] : []); } };
</script><iframe src="freecell/?deal=1"></iframe>"""

async def together():
    async with async_playwright() as p:
        b = (await p.chromium.launch(executable_path=CHROME)) if CHROME else (await p.chromium.launch())
        ctx = await new_ctx(b, {'width':1280,'height':720})
        errs = []; pages = []
        async def pass_on(source, what, data):
            for pg in pages:
                if pg != source['page']: await pg.evaluate('([what, data]) => table[what](data)', [what, data])
        await ctx.expose_binding('tellOthers', pass_on)
        await ctx.route('**/table.html*', lambda r: r.fulfill(content_type='text/html', body=TABLE_HTML))
        for query, size in (('?big&quiet', None), ('', {'width':390,'height':780}), ('', {'width':390,'height':780})):
            pg = await new_page(ctx)
            pg.on('pageerror', lambda e: errs.append(str(e)))
            if size: await pg.set_viewport_size(size)
            await pg.goto(BASE + 'table.html' + query)
            await pg.wait_for_function('() => window.table')
            pages.append(pg)
        tv, ana, ben = pages; on = [pg.frame_locator('iframe') for pg in pages]
        moves = await get_solution(ana, 1)
        now = lambda pg: pg.evaluate('() => table.now()')
        same = lambda pg, n: pg.wait_for_function('n => table.now().moves.length === n', arg=n, timeout=5000)
        # A card picked up on one phone is ringed everywhere else, with a name, until it is put down.
        frame = ana.frames[1]
        src = await card_el(frame, moves[0]['from'], moves[0]['index'])
        await src.click(position={'x': 10, 'y': 8})
        await on[0].locator('.pa-held').first.wait_for()
        assert await on[2].locator('.pa-held-name').inner_text() == 'Ana' and await on[1].locator('.pa-held').count() == 0
        # The move shows everywhere, and the next one comes from the other phone.
        await frame.locator(f'[data-pile="{moves[0]["to"]}"]').click(position={'x': 10, 'y': 8})
        n = len((await now(ana))['moves'])
        for pg in (tv, ben): await same(pg, n)
        assert await on[0].locator('.pa-held').count() == 0
        # The big screen is as loud as the page around it says, whatever its own settings are, and the phones stay quiet.
        # Nobody has pressed anything on the big screen's table itself: a press on the page around it is enough.
        heard = lambda pg: pg.frames[1].evaluate("import('../js/sound.js').then((x) => x.heardSounds().length)")
        assert await heard(tv) == 0
        await tv.keyboard.press('Shift'); await tv.evaluate('table.loudness(0.5)'); await tv.wait_for_timeout(300)
        empty = {'deal': 1, 'moves': [], 'time': 0}; one = await now(ana)
        await tv.evaluate('(g) => table.follow(g)', empty); await tv.evaluate('(g) => table.follow(g)', one)
        loud = await heard(tv)
        await tv.evaluate('table.loudness(0)')
        await tv.evaluate('(g) => table.follow(g)', empty); await tv.evaluate('(g) => table.follow(g)', one)
        print('together: sounds on the big screen', loud, '| turned off', await heard(tv) - loud, '| on a phone', await heard(ana))
        assert loud > 0 and await heard(tv) == loud and await heard(ana) == 0
        # Ben holds a card while Ana undoes: the news waits until he lets go, and his drop still counts.
        await settled(ben.frames[1])
        m = moves[1]; src = await card_el(ben.frames[1], m['from'], m['index']); sb = await src.bounding_box()
        await ben.mouse.move(sb['x']+10, sb['y']+8); await ben.mouse.down(); await ben.mouse.move(sb['x']+40, sb['y']+60, steps=4)
        await on[0].locator('.pa-held').first.wait_for()
        await frame.get_by_role('button', name='Undo').click(); await same(tv, 0)
        assert len((await now(ben))['moves']) == n and await ben.frames[1].locator('.pa-ghost').count() == 1
        await ben.mouse.move(5, 5); await ben.mouse.up(); await same(ben, 0)
        assert await ben.frames[1].locator('.pa-ghost').count() == 0
        # Most of a solution comes from the big screen at once; the phones finish it, each in turn.
        left = 10
        most = await tv.frames[1].evaluate('''async (moves) => {
          const { createEngine } = await import('../js/engine.js'), { packMoves } = await import('../js/shared.js');
          const E = createEngine(window.Parlor), all = []; let s = E.initial(1);
          for (const m of moves) { all.push(m); s = E.apply(s, m); for (let a; (a = E.nextAuto(s, 'safe'));) { all.push(a); s = E.apply(s, a); } }
          return { deal: 1, moves: packMoves(all), time: 60000 };
        }''', [{k: m[k] for k in ('from', 'index', 'to')} for m in moves[:-left]])
        for pg in pages: assert await pg.evaluate('(g) => table.follow(g)', most)
        for i, m in enumerate(moves[-left:]):
            pg = pages[1 + i % 2]
            await tap_move(pg.frames[1], m)
            n = len((await now(pg))['moves'])
            for other in pages: await same(other, n)
        for pg in pages: await pg.wait_for_function("() => said.includes('won')", timeout=15000)
        await on[1].get_by_text('Solved!').wait_for(); await on[2].get_by_text('Solved!').wait_for()
        assert await on[0].get_by_text('Solved!').count() == 0 # the page around it said it had its own ending
        # A new deal from one phone is everybody's, and closes the other's win screen.
        await on[1].get_by_role('button', name='Deal again').click(); await same(tv, 0); await same(ben, 0)
        assert (await now(tv))['deal'] == (await now(ben))['deal'] == (await now(ana))['deal']
        await on[2].get_by_text('Solved!').wait_for(state='detached')
        # Nothing of it was saved or counted, and a game that breaks the rules is refused.
        keys = await ana.evaluate("Object.keys(localStorage).filter((k) => /game|stats|lastDeal/.test(k))")
        bad = await tv.evaluate("table.follow({ deal: 1, moves: ['tableau.0 0 cell.0'], time: 0 })")
        print('together: solved by two phones in step with a big screen | saved', keys, '| bad game taken', bad, '| errors', errs)
        assert keys == [] and bad is False and not errs
        await b.close()

TESTS = {'play': play, 'pwa': pwa, 'calendar': calendar, 'replays': replays, 'nextcards': nextcards, 'lab': lab, 'solitaire': solitaire, 'trackpad': trackpad, 'peaks': peaks, 'desk': desk, 'dwell': dwell, 'sound': sound, 'packs': packs, 'packscreens': packscreens, 'create': create, 'settingsnav': settingsnav, 'toss': toss, 'home': home, 'together': together}

async def main():
    names = sys.argv[1:] or list(TESTS)
    bad = [n for n in names if n not in TESTS]
    if bad: sys.exit(f'unknown e2e test {bad}; choose from {list(TESTS)}')
    for n in names:
        t = time.time()
        await TESTS[n]()
        print(f'[e2e] {n} passed in {time.time() - t:.1f}s')

asyncio.run(main())
