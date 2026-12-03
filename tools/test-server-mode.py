# Server mode, end to end: LGV served by a stand-in server (tools/test-server.js) in headless Chromium.
# Run after node tools/build.js:  python3 tools/test-server-mode.py
# Checks: a BAM opens by /d/… with the session cookie (also inside the workers); no request leaves the
# page's origin; the Link button gives /open?… without the token; a 401 shows "Session expired" with a
# sign-in link and is not retried; a broken block leaves the normal mode; without the block LGV is as
# before (public reference preset, update check) and a link to another origin gets no cookie.
import json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8765 + os.getpid() % 1000
BASE = f'http://127.0.0.1:{PORT}'
fails = 0
def ok(cond, msg):
    global fails
    print(('OK   ' if cond else 'FAIL ') + msg)
    if not cond: fails += 1
def server_log():
    return json.loads(urllib.request.urlopen(BASE + '/__log').read())
def clear_log():
    urllib.request.urlopen(BASE + '/__clear').read()

srv = subprocess.Popen(['node', os.path.join(ROOT, 'tools', 'test-server.js'), str(PORT)], stdout=subprocess.PIPE)
srv.stdout.readline()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        def new_page(cookie=True):
            ctx = b.new_context(viewport={'width': 1280, 'height': 760})
            ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
            if cookie:
                ctx.add_cookies([{'name': 'lgv_session', 'value': 's3cr3t', 'url': BASE},
                                 {'name': 'lgv_session', 'value': 's3cr3t', 'url': f'http://localhost:{PORT}'}])
            pg = ctx.new_page()
            reqs, errs = [], []
            pg.on('request', lambda r: reqs.append(r.url))
            pg.on('pageerror', lambda e: errs.append(str(e)))
            # nothing may really leave this machine: requests elsewhere are recorded, then aborted
            pg.route('**/*', lambda r: r.continue_() if r.request.url.startswith((BASE, f'http://localhost:{PORT}', 'blob:', 'data:')) else r.abort())
            return pg, reqs, errs
        def wait_tracks(pg, n=1, ms=15000):
            t = time.time()
            while time.time() - t < ms / 1000:
                if pg.evaluate('S.tracks.length') >= n and pg.evaluate('!!(S.data || S.tracks.some(T => T.worker))'): return True
                pg.wait_for_timeout(200)
            return False
        outside = lambda reqs, own: [u for u in reqs if not u.startswith(own) and not u.startswith(('blob:', 'data:'))]

        # 1. server mode: open a BAM by /d/… with the cookie
        clear_log()
        pg, reqs, errs = new_page()
        t0 = time.time()
        pg.goto(BASE + '/viewer/#ref=demo38&file=/d/tok123/S1/demo.bam&locus=demo:11900-12100')
        opened = wait_tracks(pg)
        pg.wait_for_function('S.tracks.length && S.tracks[0].bam && S.data !== undefined', timeout=10000)
        pg.wait_for_timeout(1500)
        ms = (time.time() - t0) * 1000
        reads = pg.evaluate('S.tracks.length ? S.tracks[0].name : ""')
        log = server_log()
        dreq = [x for x in log if x['path'].startswith('/d/')]
        ok(opened and reads == 'demo.bam' and dreq and all(x['cookie'] for x in dreq) and any(x['path'].endswith('.bai') for x in dreq),
           f'BAM opened by /d/tok123/S1/demo.bam with the cookie: {len(dreq)} data requests, all with the cookie, index found next to it ({ms:.0f} ms to open)')
        ok(pg.evaluate('POOL.ok === true && S.tracks[0].worker !== null'), 'the sample is read in a worker (blob:), and the worker\'s requests carried the cookie too')
        ok(pg.evaluate("S.fasta && S.fasta.name") == 'demo.fa' and pg.evaluate("[...document.getElementById('refPreset').options].map(o => o.value).join()") == ',demo38'
           and pg.evaluate("[...document.getElementById('startRef').options].map(o => o.value).join()") == 'last,demo,none',
           'the server\'s references replace the public presets (Open → Reference, View → At start open)')
        cat = pg.evaluate("(() => { const a = document.getElementById('catalogBtn'); return a.hidden ? '' : a.getAttribute('href'); })()")
        ok(cat == BASE + '/catalog', 'Catalog button in the top bar: ' + cat)
        pg.wait_for_timeout(3500)  # past the time of the update check
        out = outside(reqs, BASE)
        ok(not out and not errs, f'server mode: {len(reqs)} requests, none outside the page\'s origin (no S3, no GitHub, no update check)' + (': ' + ', '.join(out[:5]) if out else '') + (' errors: ' + '; '.join(errs) if errs else ''))

        # 2. Link: the server's link, no token
        pg.click('#copyLink'); pg.wait_for_timeout(300)
        link = pg.evaluate('navigator.clipboard.readText()')
        ok(link.startswith(BASE + '/open?') and 'sample=S1' in link and 'locus=demo' in link and 'ref=demo38' in link and 'tok123' not in link and '/d/' not in link,
           'Link gives the server\'s link without the token: ' + link)

        # 3. 401: session expired, sign-in link, no retry loop
        pg.context.clear_cookies()
        clear_log()
        pg.evaluate("document.getElementById('locus').value = 'demo:30000-30200'")
        pg.press('#locus', 'Enter')
        pg.wait_for_timeout(2500)
        msg = pg.evaluate("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent")
        href = pg.evaluate("(document.querySelector('#toast a') || {}).href || ''")
        pg.wait_for_timeout(3000)
        n401 = len([x for x in server_log() if x['path'].startswith('/d/')])
        ok('Session expired' in msg and href.startswith(BASE + '/login?next=') and 'tok123' not in href and '%2Fopen%3F' in href,
           f'401: "{msg.strip()[:60]}", sign-in link {href[len(BASE):]}')
        ok(n401 <= 4, f'after the 401 nothing is retried: {n401} data request(s) in 5.5 s')
        pg.context.close()

        # 3b. a 401 on opening (an expired token)
        pg, reqs, errs = new_page()
        pg.goto(BASE + '/viewer/#ref=demo38&file=/d/expired/S1/demo.bam&locus=demo:1000-1200')
        pg.wait_for_timeout(2500)
        msg = pg.evaluate("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent")
        ok('Session expired' in msg, 'a 401 when opening a sample shows the same message: ' + msg.strip()[:60])
        pg.context.close()

        # 4. a link to another server in server mode is not read
        clear_log()
        pg, reqs, errs = new_page()
        pg.goto(BASE + f'/viewer/#ref=demo38&file=http://localhost:{PORT}/pub/demo.bam&locus=demo:1000-1200')
        pg.wait_for_timeout(2500)
        out = outside(reqs, BASE)
        ok(not out and pg.evaluate('S.tracks.length') == 0, 'server mode: a link to another origin is refused, not requested')
        pg.context.close()

        # 5. a broken block fails closed: locked to this server's data paths, no Link, a message
        pg, reqs, errs = new_page()
        pg.goto(BASE + '/bad/#ref=/ref/demo/demo.fa&file=/d/tok123/S1/demo.bam&locus=demo:11900-12100')
        wait_tracks(pg); pg.wait_for_timeout(4000)
        msg = pg.evaluate("document.getElementById('toast').textContent")
        out = outside(reqs, BASE)
        ok(pg.evaluate('HOST !== null && HOST.locked === true') and 'not valid' in msg and pg.evaluate("document.getElementById('catalogBtn').hidden")
           and pg.evaluate("document.getElementById('copyLink').hidden") and pg.evaluate('S.tracks.length') == 1 and not out
           and pg.evaluate("document.getElementById('refPreset').options.length") == 1,
           'a broken lgv-host block fails closed: this server\'s data only (BAM opened), no public presets, no request outside, Link hidden, message: ' + msg.strip()[:60])
        pg.context.close()
        # 5b. server mode: nothing is kept in localStorage (data paths carry tokens)
        pg, reqs, errs = new_page()
        pg.goto(BASE + '/viewer/#ref=/ref/demo/demo.fa&file=/d/tok123/S1/demo.bam&locus=demo:11900-12100')
        wait_tracks(pg); pg.wait_for_timeout(1000)
        ok(pg.evaluate("localStorage.getItem('lgv.lastRef')") is None, 'server mode: no last reference stored')
        pg.context.close()

        # 6. no block: as before (public GRCh38 preset at start, update check); relative paths work;
        # a link to another origin gets no cookie
        pg, reqs, errs = new_page()
        pg.goto(BASE + '/plain/')
        pg.wait_for_timeout(4500)
        ok(any('igv-genepattern-org.s3.amazonaws.com/genomes/seq/hg38/hg38.fa' in u for u in reqs) and any(u.endswith('avlavrov.github.io/LGV/version.json') for u in reqs)
           and pg.evaluate("document.getElementById('refPreset').options.length") == 4 and pg.evaluate("document.getElementById('catalogBtn').hidden"),
           'without the block LGV is as before: GRCh38 from the public preset at start, the update check, the public presets list')
        pg.context.close()
        clear_log()
        pg, reqs, errs = new_page()
        pg.goto(BASE + f'/plain/#ref=/ref/demo/demo.fa&file=/d/tok123/S1/demo.bam&file=http://localhost:{PORT}/pub/demo.bam&locus=demo:11900-12100')
        wait_tracks(pg, 2); pg.wait_for_timeout(1500)
        log = server_log()
        own = [x for x in log if x['path'].startswith(('/d/', '/ref/'))]
        other = [x for x in log if x['path'].startswith('/pub/')]
        ok(pg.evaluate('S.tracks.length') == 2 and own and all(x['cookie'] for x in own) and other and not any(x['cookie'] for x in other) and all(x['origin'] for x in other),
           f'no block: /ref/… and /d/… paths open with the cookie ({len(own)} requests); the other origin (localhost) is read without it ({len(other)} requests)')
        pg.click('#copyLink'); pg.wait_for_timeout(300)
        link = pg.evaluate('navigator.clipboard.readText()')
        ok(link.startswith(BASE + '/plain/#ref=') and 'file=' in link, 'no block: Link is LGV\'s own link, as before')
        pg.context.close()
        b.close()
finally:
    srv.terminate()
print(f'\n{fails} check(s) failed' if fails else '\nAll server-mode checks passed')
sys.exit(1 if fails else 0)
