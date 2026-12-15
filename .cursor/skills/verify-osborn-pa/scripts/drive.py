#!/usr/bin/env python3
"""Drive OSBORN PA the way its owner does, against the instance launch.sh started.

Usage: drive.py [feature ...]   (default: all; names in FEATURES at the bottom)
`ui-*` features open the production Next server in Playwright's chromium and use the real /login,
/goal, /calendar, /knowledge, /review, /settings pages like a person. `api-*` hit the HTTP surface
with and without a session. `repo-*` run the repo's own gates (vitest, governance, the CI DB and browser
harnesses, the python pa tests). Anything that needs an external credential or a host tool this box
lacks is recorded as BLOCKED, never PASS.
Evidence: $VERIFY_ROOT/evidence/<stamp>-<feature>/summary.json (+ screenshots, logs).
Exit codes: 0 = no FAIL and every BLOCKED item is on KNOWN_BLOCKED (listed in the summary); 1 = at least one FAIL;
2 = unknown feature or a BLOCKED item that is not on KNOWN_BLOCKED.
"""
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
REPO = SCRIPTS.parents[3]
ROOT = Path(os.environ.get('VERIFY_ROOT') or Path(os.environ.get('TMPDIR', '/tmp')) / 'verify-osborn-pa')
PORT = int(os.environ.get('VERIFY_PORT', '18830'))
BASE = f'http://127.0.0.1:{PORT}'
CACHE = Path(os.environ.get('VERIFY_CACHE') or Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'verify-osborn-pa')
BROWSERS = Path(os.environ.get('PLAYWRIGHT_BROWSERS_PATH') or Path.home() / '.cache' / 'ms-playwright')
STACK = json.loads((ROOT / 'run' / 'stack.json').read_text()) if (ROOT / 'run' / 'stack.json').exists() else None
PG_NATIVE_PORT = '55440'
RUNS = []
# Routes that answer 5xx on the stand-in only because an external service is absent (known BLOCKED).
EXPECTED_5XX = {
    '/api/notion-goals': 'Notion is not configured (NOTION_* env)',
    '/api/notion-schedule': 'Notion Schedule DB is not configured (NOTION_SCHEDULE_DATABASE_ID)',
}
# /api/knowledge-briefing answers 500 on the stand-in: it selects saved_urls.digest (apps/web/app/api/knowledge-briefing/route.js:111).
# No migration adds that column and the repo's local baseline omits it (apps/web/scripts/bridge/local-schema.mjs:56),
# while the repo's own production catalog snapshot has it (apps/web/scripts/fixtures/knowledge-legacy-catalog-20260920.sql:18).
# That is a gap in the repo's local schema, so it is recorded FAIL, not BLOCKED.
PRODUCT_5XX = {
    '/api/knowledge-briefing': 'column saved_urls.digest does not exist on the repo local baseline: route apps/web/app/api/knowledge-briefing/route.js:111 selects it, baseline apps/web/scripts/bridge/local-schema.mjs:56 lacks it (production catalog snapshot apps/web/scripts/fixtures/knowledge-legacy-catalog-20260920.sql:18 has it)',
}

# BLOCKED items that are known and expected on this box: (feature, regex on the check name, why it cannot be proven here,
# where CI covers it). A BLOCKED item that matches none of these is unexpected and makes the run exit 2.
KNOWN_BLOCKED = [
    ('blocked', r'^Notion-backed goals/schedule', 'needs NOTION_* credentials and the Notion API', 'not covered by CI (needs Notion)'),
    ('blocked', r'^LLM-backed features', 'needs LLM provider keys and their APIs', 'not covered by CI (needs provider keys)'),
    ('blocked', r'^Telegram / Feishu / Discord / Facebook bots', 'needs bot tokens and the platforms', 'not covered by CI (needs bot tokens)'),
    ('blocked', r'^Real Supabase project', 'the stand-in GoTrue is synthetic (no mail, no OAuth)', 'not covered by CI (needs a real Supabase project)'),
    ('blocked', r'^Upstash Redis / Vercel KV caches', 'needs KV_/UPSTASH_ credentials', 'not covered by CI (needs KV credentials)'),
    ('blocked', r'^IMA connector, Obsidian write', 'needs external accounts or a vault', 'not covered by CI (needs external accounts)'),
    ('blocked', r'^Deployment: Vercel', 'needs deployment secrets and a public URL', 'not covered by CI (deployment)'),
    ('blocked', r'^Chrome/Safari clipper installed in a real browser', 'needs the extension store / a real Safari', 'contract tests only: CI Monorepo Health job workspace (npm run ci:all) runs test:clipper / test:safari-clipper, also run here in repo-gates'),
    ('blocked', r'^npm audit / dependency advisories', 'needs the npm registry; session.sh runs offline', 'not part of the CI workflows'),
    ('blocked', r'^Docker-based pieces', 'needs a docker daemon; not started here', 'not covered by CI'),
]


class Run:
    def __init__(self, feature):
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        self.dir = ROOT / 'evidence' / f'{stamp}-{feature}'
        self.dir.mkdir(parents=True, exist_ok=True)
        self.feature, self.checks = feature, []
        RUNS.append(self)

    def check(self, name, ok, detail='', blocked=False):
        status = 'BLOCKED' if blocked else ('PASS' if ok else 'FAIL')
        self.checks.append({'check': name, 'status': status, 'detail': str(detail)[:600]})
        print(f'{status:7} {self.feature}: {name}' + (f' -- {detail}' if detail and status != 'PASS' else ''), flush=True)
        return bool(ok)

    def block(self, name, reason):
        return self.check(name, False, reason, blocked=True)

    def eq(self, name, got, want):
        return self.check(name, got == want, f'got {got!r}, want {want!r}')

    def save(self, name, content):
        if not isinstance(content, (bytes, str)):
            content = json.dumps(content, ensure_ascii=False, indent=2)
        (self.dir / name).write_bytes(content if isinstance(content, bytes) else content.encode())

    def finish(self):
        counts = {s: sum(c['status'] == s for c in self.checks) for s in ('PASS', 'FAIL', 'BLOCKED')}
        head = os.popen(f'git -C "{REPO}" rev-parse --short HEAD').read().strip()
        self.save('summary.json', {'feature': self.feature, 'head': head, 'base': BASE, 'counts': counts, 'checks': self.checks})
        print(f'== {self.feature}: {counts["PASS"]}/{len(self.checks)} pass, {counts["FAIL"]} fail, '
              f'{counts["BLOCKED"]} blocked -> {self.dir}', flush=True)
        return counts['FAIL'] == 0 and counts['BLOCKED'] == 0


# ------------------------------------------------------------------ helpers

def child_env(extra=None):
    """Clean environment for repo commands: the tools venv first (python3 with pytest), no inherited secrets."""
    path = ':'.join([str(CACHE / 'tools/bin'), str(CACHE / 'bin'), str(CACHE / 'pgtools'), str(CACHE / 'pg/node_modules/@embedded-postgres/linux-x64/native/bin'), str(Path(shutil.which('node')).parent), '/usr/local/bin:/usr/bin:/bin'])
    env = {'PATH': path, 'HOME': str(Path.home()), 'CI': 'true', 'NO_COLOR': '1', 'PLAYWRIGHT_BROWSERS_PATH': str(BROWSERS),
           'PGHOST': '127.0.0.1', 'PGPORT': '55439', 'PGUSER': os.environ.get('USER') or subprocess.run(['id', '-un'], capture_output=True, text=True).stdout.strip(),
           'LC_ALL': 'C.UTF-8', 'TZ': 'UTC'}   # UTC like the GitHub runners; a DST-local box shifts date-interval assertions by an hour
    env.update(extra or {})
    return env


def sh(cmd, cwd=REPO, env=None, timeout=900):
    t0 = time.time()
    try:
        p = subprocess.run(cmd, cwd=cwd, env=env or child_env(), capture_output=True, text=True, timeout=timeout)
        return p.returncode, (p.stdout or '') + (p.stderr or ''), round(time.time() - t0)
    except subprocess.TimeoutExpired as e:
        return 124, f'timeout after {timeout}s\n' + str(e.stdout or '')[-300:], round(time.time() - t0)


def headless_shell():
    found = sorted(glob.glob(str(BROWSERS / 'chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell')))
    return found[-1] if found else None


@contextmanager
def browser():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, executable_path=headless_shell())
        try:
            yield b
        finally:
            b.close()


def login(b, user, logs=None):
    """A fresh browser context signed in through the real /login form -> (ctx, page)."""
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    pg = ctx.new_page()
    if logs is not None:
        pg.on('pageerror', lambda e: logs['pageerror'].append(str(e)[:200]))
        pg.on('response', lambda r: logs['bad'].append((r.status, r.url.replace(BASE, '').split('?')[0])) if (r.status >= 500) else None)
    pg.goto(BASE + '/login', wait_until='networkidle')
    pg.locator('input[type=email]').fill(user['email'])
    pg.locator('input[type=password]').fill(user['password'])
    pg.locator('button[type=submit]').click()
    pg.wait_for_url('**/workspace', timeout=20000)
    pg.wait_for_timeout(1500)
    return ctx, pg


def new_logs():
    return {'pageerror': [], 'bad': []}


def marker(user):
    return user['goalTitle'].rsplit(' ', 1)[0]


def main_text(pg):
    return pg.locator('body').inner_text()


def psql(sql):
    rc, out, _ = sh(['psql', '-X', '-qAt', '-d', STACK['database'], '-c', sql], timeout=30)
    return out.strip() if rc == 0 else f'psql error: {out[-200:]}'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def http(path, method='GET', headers=None):
    req = urllib.request.Request(BASE + path, method=method, headers=headers or {})
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=30) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


# ------------------------------------------------------------------ ui features

def f_ui_auth(r):
    A, B_ = STACK['A'], STACK['B']
    with browser() as b:
        ctx = b.new_context(viewport={'width': 1440, 'height': 900})
        pg = ctx.new_page()
        pg.goto(BASE + '/workspace', wait_until='networkidle')
        r.check('anonymous /workspace redirects to /login?next=/workspace', '/login' in pg.url and 'next=%2Fworkspace' in pg.url, pg.url)
        pg.locator('input[type=email]').fill('nobody@example.com')
        pg.locator('input[type=password]').fill('wrong-password')
        pg.locator('button[type=submit]').click()
        pg.wait_for_timeout(2000)
        r.check('wrong credentials: error shown, stays on /login', '邮箱或密码错误' in pg.locator('body').inner_text() and '/login' in pg.url, pg.url)
        pg.goto(BASE + '/register', wait_until='networkidle')
        r.check('/register is invite-only while SIGNUPS_ENABLED=false', '仅限邀请注册' in pg.locator('body').inner_text())
        pg.screenshot(path=str(r.dir / 'register.png'))
        ctx.close()
        ctx, pg = login(b, A)
        r.check('owner A logs in through /login and lands on /workspace', pg.url.endswith('/workspace'), pg.url)
        r.check('sidebar renders the main navigation', all(pg.locator('aside a, nav a').filter(has_text=t).count() > 0 for t in ('目标', '日程', '知识库', '设置')))
        pg.screenshot(path=str(r.dir / 'workspace-A.png'))
        pg.goto(BASE + '/settings', wait_until='networkidle')
        r.check('/settings shows A\'s own email', A['email'] in main_text(pg))
        pg.get_by_text('退出登录').click()
        pg.wait_for_url('**/login**', timeout=15000)
        r.check('sign out lands on /login', '/login' in pg.url, pg.url)
        pg.goto(BASE + '/workspace', wait_until='networkidle')
        r.check('after sign out /workspace is gated again', '/login' in pg.url, pg.url)
        ctx.close()
        ctx, pg = login(b, B_)
        pg.goto(BASE + '/settings', wait_until='networkidle')
        t = main_text(pg)
        r.check('second user B signs in and sees B\'s email, not A\'s', B_['email'] in t and A['email'] not in t)
        ctx.close()
    return r.finish()


def f_ui_nav(r):
    A = STACK['A']
    pages = {'今日简报': '/today', '工作台': '/workspace', '目标': '/goal', '日程': '/calendar', '轻重缓急': '/workspace?view=priority',
             '要事矩阵': '/workspace?view=matrix', '知识库': '/knowledge', '今日阅读': '/knowledge/today', '读前读后校准': '/knowledge/outcomes',
             '知识读器': '/knowledge/reader', '日记': '/workspace?view=diary', '每日摘要': '/summary', '复盘与待我判断': '/review',
             '战略雷达': '/strategic-radar', '健康工作台': '/today/health', '设置': '/settings', '剪藏设置': '/settings/clipper',
             '大语言模型': '/settings/llm', '文档门户': '/portal', '快速剪藏': '/clip'}
    with browser() as b:
        logs = new_logs()
        ctx, pg = login(b, A, logs)
        hrefs = pg.evaluate("()=>[...document.querySelectorAll('aside a[href]')].map(a=>[a.innerText.trim().replace(/\\n/g,' '),a.getAttribute('href')])")
        shown = dict(hrefs)
        missing = {k: v for k, v in pages.items() if shown.get(k) != v}
        r.check('sidebar links point at the documented routes', not missing, f'missing or different: {missing}')
        for label, href in pages.items():
            before = len(logs['bad']); errs = len(logs['pageerror'])
            resp = pg.goto(BASE + href, wait_until='networkidle')
            pg.wait_for_timeout(1200)
            body = pg.locator('body').inner_text().strip()
            fresh = logs['bad'][before:]
            unexpected = [x for x in fresh if x[1] not in EXPECTED_5XX and x[1] not in PRODUCT_5XX]   # PRODUCT_5XX is reported as its own FAIL line below
            ok = resp.status == 200 and '/login' not in pg.url and len(body) > 40 and not unexpected and len(logs['pageerror']) == errs
            r.check(f'{label} ({href}) renders for A without page errors or unexpected 5xx', ok,
                    f'status {resp.status}, url {pg.url}, 5xx {unexpected}, pageerrors {logs["pageerror"][errs:]}')
            for status, path in fresh:
                if path in EXPECTED_5XX:
                    r.block(f'{href}: background call {path} -> {status}', EXPECTED_5XX[path])
                elif path in PRODUCT_5XX:
                    r.check(f'{href}: background call {path} -> {status}', False, PRODUCT_5XX[path])
        ctx.close()
    return r.finish()


def f_ui_goals(r):
    A, B_ = STACK['A'], STACK['B']
    title = f'验证目标 {int(time.time())}'
    with browser() as b:
        ctx, pg = login(b, A)
        pg.goto(BASE + '/goal', wait_until='networkidle')
        pg.wait_for_timeout(1000)
        r.check('goal board shows A\'s seeded goal', A['goalTitle'] in main_text(pg))
        pg.get_by_label('在今日目标添加卡片').click()
        ta = pg.get_by_label('输入要添加到今日目标的目标')
        ta.fill(title)
        with pg.expect_response(lambda x: '/api/life/goals' in x.url and x.request.method == 'POST') as resp:
            ta.press('Enter')
        r.eq('adding the card POSTs /api/life/goals -> 201', resp.value.status, 201)
        pg.wait_for_timeout(800)
        r.check('new card appears in 今日目标', pg.locator('.goal-card-shell', has_text=title).count() == 1)
        r.eq('goals row stored for A in column_name=today', psql(f"select column_name||'|'||done from goals where title='{title}' and user_id='{A['id']}'"), 'today|false')
        pg.reload(wait_until='networkidle')
        pg.wait_for_timeout(1500)
        r.check('card survives a reload (server-backed, not just local state)', pg.locator('.goal-card-shell', has_text=title).count() == 1)
        card = pg.locator('.goal-card-shell', has_text=title).first
        card.hover()
        with pg.expect_response(lambda x: '/api/life/goals' in x.url and x.request.method == 'PATCH') as resp:
            card.get_by_label('完成目标').click(timeout=5000)
        r.eq('completing the goal PATCHes -> 200', resp.value.status, 200)
        pg.reload(wait_until='networkidle')
        pg.wait_for_timeout(1500)
        card = pg.locator('.goal-card-shell', has_text=title).first
        r.check('completion persists after reload (button flips to 取消完成)', card.get_by_label('取消完成').count() == 1)
        r.eq('goals row is done', psql(f"select done from goals where title='{title}' and user_id='{A['id']}'"), 't')
        pg.screenshot(path=str(r.dir / 'goal-board-A.png'))
        ctx.close()
        ctx, pg = login(b, B_)
        pg.goto(BASE + '/goal', wait_until='networkidle')
        pg.wait_for_timeout(1500)
        t = main_text(pg)
        r.check('user B\'s board shows none of A\'s goals', title not in t and marker(A) not in t)
        r.check('ordinary user B is told the life board needs admin rights (需要管理员权限)', '需要管理员权限' in t)
        ctx.close()
    return r.finish()


def f_ui_calendar(r):
    A, B_ = STACK['A'], STACK['B']
    with browser() as b:
        ctx, pg = login(b, A)
        pg.goto(BASE + '/calendar', wait_until='networkidle')
        pg.wait_for_timeout(1500)
        t = main_text(pg)
        r.check('calendar week view shows A\'s seeded event', A['eventTitle'] in t, t[:120])
        r.check('calendar week view shows A\'s seeded task', A['taskTitle'] in t)
        for view in ('日', '3日', '月', '周'):
            pg.get_by_role('button', name=view, exact=True).first.click()
            pg.wait_for_timeout(600)
            r.check(f'view switch "{view}" renders without leaving /calendar', '/calendar' in pg.url and len(main_text(pg)) > 20, pg.url)
        pg.screenshot(path=str(r.dir / 'calendar-A.png'))
        ctx.close()
        ctx, pg = login(b, B_)
        pg.goto(BASE + '/calendar', wait_until='networkidle')
        pg.wait_for_timeout(1500)
        t = main_text(pg)
        r.check('user B\'s calendar shows none of A\'s events or tasks', marker(A) not in t)
        ctx.close()
    return r.finish()


def f_ui_knowledge(r):
    A, B_ = STACK['A'], STACK['B']
    with browser() as b:
        ctx, pg = login(b, A)
        pg.goto(BASE + '/knowledge', wait_until='networkidle')
        pg.wait_for_timeout(2500)
        r.check('knowledge library lists A\'s seeded article', A['title'] in main_text(pg))
        pg.get_by_text(A['title']).last.click()
        pg.wait_for_timeout(2500)
        r.check('opening the article keeps A on the reader without errors', '/login' not in pg.url and len(main_text(pg)) > 40, pg.url)
        pg.screenshot(path=str(r.dir / 'knowledge-A.png'))
        pg.goto(BASE + '/review', wait_until='networkidle')
        pg.wait_for_timeout(2000)
        r.check('/review shows A\'s pending knowledge judgement', f"{marker(A)} review reason" in main_text(pg))
        pg.goto(BASE + '/summary', wait_until='networkidle')
        pg.wait_for_timeout(1500)
        r.check('/summary shows the day\'s todo/done counts', re.search(r'\d+ 项待办', main_text(pg)) is not None)
        ctx.close()
        ctx, pg = login(b, B_)
        pg.goto(BASE + '/knowledge', wait_until='networkidle')
        pg.wait_for_timeout(2500)
        t = main_text(pg)
        r.check('user B\'s library shows B\'s article and none of A\'s', B_['title'] in t and marker(A) not in t)
        pg.goto(BASE + '/review', wait_until='networkidle')
        pg.wait_for_timeout(2000)
        r.check('user B\'s /review shows none of A\'s items', marker(A) not in main_text(pg))
        ctx.close()
    return r.finish()


# ------------------------------------------------------------------ api features

def f_api_auth(r):
    A, B_ = STACK['A'], STACK['B']
    gated = ['/api/knowledge-list', '/api/app-state', '/api/life/goals', '/api/life/tasks', '/api/review-queue', '/api/knowledge-stats',
             '/api/timeline', '/api/inbox', '/api/journal', '/api/calendar.ics', '/api/portal-history']
    for path in gated:
        status, _ = http(path)
        r.eq(f'anonymous GET {path} -> 401', status, 401)
    status, _ = http('/workspace')
    r.check('anonymous page request is redirected to /login (proxy gate)', status in (302, 303, 307, 308), status)
    status, _ = http('/api/inbox', headers={'Authorization': 'Bearer not-a-token'})
    r.eq('bogus bearer token -> 401', status, 401)
    with browser() as b:
        for who, other in ((A, B_), (B_, A)):
            ctx, pg = login(b, who)
            got = ctx.request.get(BASE + '/api/knowledge-list')
            text = got.text()
            r.check(f'{who["email"].split("-")[0]}: session cookie reads own /api/knowledge-list ({got.status}) and sees own article', got.status == 200 and who['title'] in text, text[:120])
            r.check(f'{who["email"].split("-")[0]}: /api/knowledge-list contains nothing of the other user', marker(other) not in text)
            got = ctx.request.get(BASE + '/api/life/goals')
            text = got.text()
            if who is A:
                r.check('alpha (owner/admin): /api/life/goals returns own goal only (200)', got.status == 200 and who['goalTitle'] in text and marker(other) not in text, text[:120])
            else:
                r.check('bravo (ordinary user): /api/life/goals is admin-only -> 403, no data', got.status == 403 and marker(A) not in text, f'{got.status} {text[:120]}')
            ctx.close()
    return r.finish()


# ------------------------------------------------------------------ repo gates

def f_repo_gates(r):
    def gate(name, cmd, timeout=1500):
        rc, out, sec = sh(cmd, timeout=timeout)
        r.save(re.sub(r'\W+', '_', name) + '.log', out)
        r.check(f'{name} rc={rc} in {sec}s', rc == 0, out[-300:])
        return rc, out
    rc, out = gate('npm run test:web (vitest, human-calendar)', ['npm', 'run', 'test:web'])
    m = re.search(r'Tests\s+(\d+) passed(?: \| (\d+) skipped)?', out)
    if m:
        r.check(f'vitest totals: {m.group(1)} passed, {m.group(2) or 0} skipped', True)
    gate('npm run ci:governance (bootstrap status, contracts, workspace/workflow integrity)', ['npm', 'run', 'ci:governance'])
    gate('npm run test:shared (domain, sdk, prompt-kit, mcp)', ['npm', 'run', 'test:shared'])
    gate('npm run test:clipper', ['npm', 'run', 'test:clipper'])
    gate('npm run test:safari-clipper', ['npm', 'run', 'test:safari-clipper'])
    gate('npm run test:bot (pytest, apps/bot-telegram)', ['npm', 'run', 'test:bot'])
    return r.finish()


def workflow_steps():
    """Single-line `run:` steps of the Knowledge Reader job, in order, with their step-level env."""
    lines = (REPO / '.github/workflows/knowledge-reader.yml').read_text().splitlines()
    steps, cur = [], None
    for ln in lines:
        if re.match(r'^      - ', ln):
            cur = {'name': '', 'env': {}, 'run': None, 'block': False}
            steps.append(cur)
            ln = '        ' + ln.strip()[2:]
        if cur is None:
            continue
        m = re.match(r'^        name: (.*)$', ln)
        if m:
            cur['name'] = m.group(1).strip()
        m = re.match(r'^          ([A-Z0-9_]+): (.*)$', ln)
        if m:
            cur['env'][m.group(1)] = m.group(2).strip().strip('"')
        m = re.match(r'^        run: (.*)$', ln)
        if m:
            if m.group(1).strip() in ('|', '>-', '>'):
                cur['block'] = True
            else:
                cur['run'] = m.group(1).strip()
    return [s for s in steps if s['run'] or s['block']]


NEEDS_ONLINE = ('test-browser-isolation.mjs',)
_online = []


def chromium_online():
    """navigator.onLine as the headless shell sees it here (false in a loopback-only namespace)."""
    if not _online:
        with browser() as b:
            pg = b.new_page()
            pg.goto('about:blank')
            _online.append(bool(pg.evaluate('navigator.onLine')))
    return _online[0]


def f_repo_harnesses(r):
    """The CI `database-and-browser` job: every single-line harness step, in workflow order."""
    steps = workflow_steps()
    only = os.environ.get('VERIFY_HARNESS_MATCH')   # optional regex to rerun a few steps
    ran = skipped = 0
    for s in steps:
        cmd = s['run']
        if cmd is None:
            skipped += 1
            continue
        if cmd.startswith('npm ci') or cmd == 'npm test --workspace human-calendar' or '${{' in cmd:
            skipped += 1
            continue
        if only and not re.search(only, (s['name'] or '') + ' ' + cmd):
            continue
        # the workflow writes run output under ./artifacts; keep it in the evidence directory instead of the checkout
        step_env = {k: v for k, v in s['env'].items() if '${{' not in v}
        for k, v in list(step_env.items()):
            if v.startswith('artifacts/'):
                step_env[k] = str(r.dir / v)
        env = child_env({'KNOWLEDGE_UI_EVIDENCE': str(r.dir / 'artifacts/knowledge-reader'), **step_env})
        rc, out, sec = sh(['bash', '-c', cmd], env=env, timeout=1200)
        host_missing = rc == 127 or re.search(r'(pg_config|initdb|pg_ctl): (command not found|No such file or directory)', out)
        slug = re.sub(r'\W+', '_', s['name'] or cmd)[:80]
        r.save(f'{slug}.log', out)
        short = re.sub(r'^(env -u \S+ -u \S+ -u \S+ )', '', cmd)[:110]
        label = f'CI step "{s["name"][:70]}": {short} rc={rc} in {sec}s'
        if rc != 0 and any(n in cmd for n in NEEDS_ONLINE) and not chromium_online():
            r.block(label, 'the harness needs Chromium to report navigator.onLine=true (it replays the legacy outbox only when online); inside the loopback-only namespace there is no non-loopback interface, so Chromium reports offline. Same test passes outside the namespace.')
        elif rc != 0 and host_missing:
            r.block(label, 'needs a host Postgres server toolchain (pg_config / a hard-coded Homebrew initdb) that this box does not have: ' + out[-160:].replace('\n', ' '))
        else:
            r.check(label, rc == 0, out[-300:])
        ran += 1
    r.save('plan.json', {'ran': ran, 'not_run_multiline_or_templated': skipped, 'total_steps_with_run': len(steps)})
    r.check(f'workflow parsed: {ran} single-line steps run, {skipped} multi-line/templated steps not run here', ran >= 40 or bool(only), f'ran {ran}')
    return r.finish()


def f_repo_pa_python(r):
    """The CI "Pinned release policy and atomic migration fault tests" step: python pa tests on a native postgres :55440."""
    run_dir = Path(os.environ.get('TMPDIR', '/tmp')) / f'verify-osborn-pa-native-{os.getpid()}'
    data = run_dir / 'data'
    run_dir.mkdir(parents=True, exist_ok=True)
    env = child_env()
    rc, out, _ = sh(['initdb', '-D', str(data), '-A', 'trust', '--no-locale'], env=env, timeout=120)
    if rc != 0:
        return r.check('initdb for the native test postgres', False, out[-300:]) and r.finish()
    rc, out, _ = sh(['pg_ctl', '-D', str(data), '-l', str(run_dir / 'server.log'), '-o', f'-k {run_dir} -h 127.0.0.1 -p {PG_NATIVE_PORT}', 'start', '-w'], env=env, timeout=60)
    r.check(f'native postgres up on 127.0.0.1:{PG_NATIVE_PORT}', rc == 0, out[-300:])
    try:
        for script, needs_pg in (('test-pa-release-policy.py', True), ('test-pa-personal-notes.py', True), ('test-pa-migration-bundle.py', True),
                                 ('test-pa-production-guard.py', False), ('test-pa-backup-tools.py', False), ('test-pa-release-evidence.py', False),
                                 ('test-pa-release-reconcile.py', False)):
            if needs_pg and not shutil.which('pg_controldata', path=child_env()['PATH']):
                r.block(f'python3 scripts/{script}', 'pa_local_postgres.py calls pg_controldata (postgresql-17 server package); the box has only the client tools and the embedded postgres ships initdb/pg_ctl/postgres')
                continue
            e = child_env({'PA_TEST_NATIVE_PORT': PG_NATIVE_PORT} if needs_pg else {})
            rc, out, sec = sh(['python3', f'scripts/{script}'], env=e, timeout=900)
            r.save(script + '.log', out)
            r.check(f'python3 scripts/{script} rc={rc} in {sec}s', rc == 0, out[-300:])
    finally:
        sh(['pg_ctl', '-D', str(data), 'stop', '-m', 'immediate'], env=env, timeout=60)
        shutil.rmtree(run_dir, ignore_errors=True)
    return r.finish()


def f_blocked(r):
    """Things this skill cannot honestly prove here. Always BLOCKED, never PASS."""
    r.block('Notion-backed goals/schedule (/api/notion-goals, /api/notion-schedule) and the Notion → Supabase backfill', 'need NOTION_* credentials and the Notion API; the namespace has loopback only')
    r.check('Knowledge briefing (/api/knowledge-briefing)', False, PRODUCT_5XX['/api/knowledge-briefing'])
    r.block('LLM-backed features: briefing generation, translate/TTS/understand, Brain reading, LLM settings test-call', 'need DASHSCOPE/OPENAI/MINIMAX/GEMINI keys and their APIs')
    r.block('Telegram / Feishu / Discord / Facebook bots and webhooks, voice command', 'need bot tokens and the platforms; no outbound network')
    r.block('Real Supabase project: invite emails, password reset, OAuth, email change (/auth/*)', 'the stand-in GoTrue is synthetic (no mail, no OAuth)')
    r.block('Upstash Redis / Vercel KV caches (briefing cache, rate limits)', 'need KV_/UPSTASH_ credentials')
    r.block('IMA connector, Obsidian write, channel imports, calendar feed URLs to external calendars', 'need external accounts or a vault')
    r.block('Deployment: Vercel, cron routes (CRON_SECRET), production release scripts against a live URL', 'need deployment secrets and a public URL')
    r.block('Chrome/Safari clipper installed in a real browser', 'needs the extension store / a real Safari; only the contract tests run (repo-gates)')
    r.block('npm audit / dependency advisories', 'needs the npm registry; session.sh runs offline')
    r.block('Docker-based pieces (ops/*, PowerSync)', 'rootless docker socket is not running on this box and a root dockerd must not be started')
    return r.finish()


FEATURES = {
    'ui-auth': f_ui_auth,
    'ui-nav': f_ui_nav,
    'ui-goals': f_ui_goals,
    'ui-calendar': f_ui_calendar,
    'ui-knowledge': f_ui_knowledge,
    'api-auth': f_api_auth,
    'repo-gates': f_repo_gates,
    'repo-harnesses': f_repo_harnesses,
    'repo-pa-python': f_repo_pa_python,
    'blocked': f_blocked,
}


def verdict():
    """Aggregate every feature of this run, print the summary, return the exit code."""
    checks = [(run.feature, c) for run in RUNS for c in run.checks]
    fails = [(f, c) for f, c in checks if c['status'] == 'FAIL']
    blocked = [(f, c) for f, c in checks if c['status'] == 'BLOCKED']
    npass = sum(c['status'] == 'PASS' for _, c in checks)
    known, unexpected = [], []
    for f, c in blocked:
        hit = next((k for k in KNOWN_BLOCKED if k[0] == f and re.search(k[1], c['check'])), None)
        (known if hit else unexpected).append((f, c, hit))
    print()
    print('================ verify-osborn-pa summary ================')
    print(f'PASS {npass}   FAIL {len(fails)}   BLOCKED {len(blocked)} (known {len(known)}, unexpected {len(unexpected)})')
    if fails:
        print(f'---- FAIL ({len(fails)}) ----')
        for f, c in fails:
            print(f'  FAIL       [{f}] {c["check"]} -- {c["detail"][:300]}')
    if known:
        print(f'---- BLOCKED, known and expected ({len(known)}): not proven here, not counted as PASS ----')
        for f, c, k in known:
            print(f'  BLOCKED    [{f}] {c["check"]}')
            print(f'             reason: {c["detail"][:300]}')
            print(f'             CI: {k[3]}')
    if unexpected:
        print(f'---- BLOCKED, UNEXPECTED ({len(unexpected)}): not on the known list, counts as failure ----')
        for f, c, _ in unexpected:
            print(f'  BLOCKED?   [{f}] {c["check"]} -- {c["detail"][:300]}')
    if not blocked:
        print('---- no BLOCKED items ----')
    code = 1 if fails else (2 if unexpected else 0)
    print(f'exit {code}: ' + {0: 'no FAIL; only known BLOCKED items (listed above)', 1: 'at least one FAIL', 2: 'unexpected BLOCKED item(s)'}[code])
    print('==========================================================')
    summary = {'counts': {'PASS': npass, 'FAIL': len(fails), 'BLOCKED': len(blocked), 'BLOCKED_known': len(known), 'BLOCKED_unexpected': len(unexpected)},
               'exit_code': code,
               'features': [{'feature': run.feature, 'dir': str(run.dir)} for run in RUNS],
               'fail': [{'feature': f, **c} for f, c in fails],
               'blocked_known': [{'feature': f, **c, 'ci': k[3]} for f, c, k in known],
               'blocked_unexpected': [{'feature': f, **c} for f, c, _ in unexpected]}
    out = ROOT / 'evidence' / ('session-summary-' + datetime.now().strftime('%Y%m%d-%H%M%S') + '.json')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    print(f'session summary: {out}')
    return code


def main(argv):
    want = argv or list(FEATURES)
    unknown = [w for w in want if w not in FEATURES]
    if unknown:
        print('unknown feature(s):', ', '.join(unknown), '| known:', ', '.join(FEATURES))
        return 2
    for name in want:
        r = Run(name)
        try:
            FEATURES[name](r)
        except Exception as e:  # a crashed feature is a FAIL, not a skip
            r.check('feature ran to completion', False, f'{type(e).__name__}: {e}')
    return verdict()


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
