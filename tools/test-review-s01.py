# SECURITY REVIEW S0.1 (independent reviewer) — tests that prove review findings on PR #5.
# They FAIL on the reviewed code on purpose; each passes once its finding is fixed (or is deleted if
# the owner accepts the finding). Run after node tools/build.js:  python3 tools/test-review-s01.py
#   M1  a page with a broken lgv-host block falls back to the normal mode ("fail open"): it tries the
#       public S3 reference and GitHub, and the Link button copies the /d/<token>/ path into the link.
#   L1  in server mode a launch link may name any path of the server, not only data: a crafted link
#       makes LGV send a GET with the session cookie to e.g. /logout or /admin/... (CSRF over GET,
#       also past SameSite=Strict, because the request comes from the server's own page).
import json, os, subprocess, sys, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 9765 + os.getpid() % 200
BASE = f'http://127.0.0.1:{PORT}'
fails = 0
def ok(cond, msg):
    global fails
    print(('OK   ' if cond else 'FAIL ') + msg)
    if not cond: fails += 1
def server_log(): return json.loads(urllib.request.urlopen(BASE + '/__log').read())
def clear_log(): urllib.request.urlopen(BASE + '/__clear').read()

srv = subprocess.Popen(['node', os.path.join(ROOT, 'tools', 'test-server.js'), str(PORT)], stdout=subprocess.PIPE)
srv.stdout.readline()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        def new_page():
            ctx = b.new_context(viewport={'width': 1280, 'height': 760})
            ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
            ctx.add_cookies([{'name': 'lgv_session', 'value': 's3cr3t', 'url': BASE}])
            pg = ctx.new_page(); reqs = []
            pg.on('request', lambda r: reqs.append(r.url))
            pg.route('**/*', lambda r: r.continue_() if r.request.url.startswith((BASE, 'blob:', 'data:')) else r.abort())
            return pg, reqs

        # M1: broken block, the same launch link the server would give
        pg, reqs = new_page()
        pg.goto(BASE + '/bad/#ref=/ref/demo/demo.fa&file=/d/tok123/S1/demo.bam&locus=demo:11900-12100')
        pg.wait_for_timeout(4500)
        out = [u for u in reqs if not u.startswith((BASE, 'blob:', 'data:'))]
        ok(not out, 'M1 broken lgv-host block: no request outside the page\'s origin' + (' — tried: ' + ', '.join(out[:3]) if out else ''))
        link = ''
        if pg.evaluate("!document.getElementById('copyLink').hidden"):
            pg.click('#copyLink'); pg.wait_for_timeout(300); link = pg.evaluate('navigator.clipboard.readText()')
        ok('tok123' not in link, 'M1 broken lgv-host block: Link does not carry the data token' + (' — copied: ' + link if link else ''))
        pg.context.close()

        # L1: server mode, a crafted launch link naming a non-data path of the server
        clear_log()
        pg, reqs = new_page()
        pg.goto(BASE + '/viewer/#ref=demo38&file=/d/%2e%2e/%2e%2e/logout.bam&file=/admin/delete-user.bed&locus=demo:1000-1200')
        pg.wait_for_timeout(2500)
        hit = [x['path'] for x in server_log() if x['path'].startswith(('/logout', '/admin')) and x['cookie']]
        ok(not hit, 'L1 server mode: a launch link reads only data paths, never other server paths with the cookie' + (' — sent: ' + ', '.join(hit) if hit else ''))
        pg.context.close()
        b.close()
finally:
    srv.terminate()
print(f'\n{fails} review check(s) failed' if fails else '\nAll review checks passed')
sys.exit(1 if fails else 0)
