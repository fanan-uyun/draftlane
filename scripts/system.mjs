// Runs the complete MCP -> Native Messaging -> MV3 -> isolated content script path.
// This temporary profile has its own registered host. All HTTPS requests are intercepted.
// The extension JS is the release build. Only this copy's X host grants are pre-declared
// to keep the automated test independent of Chrome permission prompt interactions.
import { mkdtempSync, readFileSync, mkdirSync, existsSync, writeFileSync, rmSync, cpSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || resolve('.playwright')
const { chromium } = await import('playwright')
const work = mkdtempSync(join(tmpdir(), 'dl-sys-')),
  profile = join(work, 'profile'),
  testExtension = join(work, 'extension')
const hostFolder = join(profile, 'NativeMessagingHosts'),
  agent = resolve('build/agent/draftlane.cjs')
const id = JSON.parse(readFileSync('assets/identity.json', 'utf8')).id,
  origin = 'chrome-extension://' + id + '/'
const quoted = (str) => "'" + str.replaceAll("'", "'\\''") + "'"
const testHome = join(work, 'home'),
  wrapper = join(work, 'run-host'),
  launchLog = join(work, 'bridge.log')
mkdirSync(hostFolder, { recursive: true })
mkdirSync(testHome, { recursive: true })
writeFileSync(
  wrapper,
  '#!/bin/sh\nexport HOME=' +
    quoted(testHome) +
    '\nexec 2>' +
    quoted(launchLog) +
    '\necho launched >&2\nexec ' +
    quoted(process.execPath) +
    ' ' +
    quoted(agent) +
    ' native "$@"\n',
  { mode: 0o700 },
)
const name = 'app.draftlane.bridge'
writeFileSync(
  join(hostFolder, name + '.json'),
  JSON.stringify({
    name,
    path: wrapper,
    description: 'Draftlane test',
    type: 'stdio',
    allowed_origins: [origin],
  }),
)
cpSync(resolve('build/extension'), testExtension, { recursive: true })
const manifestPath = join(testExtension, 'manifest.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
manifest.host_permissions = manifest.optional_host_permissions
delete manifest.optional_host_permissions
writeFileSync(manifestPath, JSON.stringify(manifest))
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  locale: 'zh-CN',
  colorScheme: 'light',
  viewport: { width: 1440, height: 950 },
  args: [
    '--disable-gpu',
    '--disable-extensions-except=' + testExtension,
    '--load-extension=' + testExtension,
    '--disable-background-networking',
    '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
})
const problems = [],
  ops = [],
  blocked = []
const out = resolve('local/qa')
mkdirSync(out, { recursive: true })
const author = 'draft_test',
  accountId = '200000000000001',
  aid = '200000000000002',
  pid = '200000000000003'
let missingReceipt = false
let holdPost,
  rejectPost = false
let legacyCalls = 0,
  sessionRequests = 0
let article,
  post,
  cover = '',
  media = 0
const mcp = new Client({ name: 'draftlane-system-tests', version: '1.0.0' })
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [agent, 'mcp'],
  env: { HOME: testHome },
  stderr: 'pipe',
})
const page = ctx.pages()[0],
  x = await ctx.newPage()
async function call(name, args = {}, expectError = false) {
  const result = await mcp.callTool({ name, arguments: args })
  const text = result.content[0].text
  if (expectError) {
    assert.ok(result.isError, 'expected tool call to fail')
    return text
  }
  assert.equal(!!result.isError, false, text.slice(0, 200))
  return JSON.parse(text)
}
async function localRpc(method, params = {}) {
  const r = await page.evaluate(
    ({ method, params }) => chrome.runtime.sendMessage({ channel: 'draftlane-ui', method, params }),
    { method, params },
  )
  if (!r.ok) throw Error(r.error)
  return r.result
}
const fixture = 'examples'
const button = (name) => page.getByRole('button', { name, exact: true })
const screenshot = async (name) => {
  await page.bringToFront()
  await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' })
}
for (const p of [page, x]) {
  p.on('pageerror', (e) => problems.push(e.message))
  p.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) problems.push(m.text().slice(0, 220))
  })
  p.setDefaultTimeout(9000)
}
function nav(name) {
  return (
    '<header><nav><a data-testid="AppTabBar_Profile_Link" href="/' +
    name +
    '">Profile</a></nav><button data-testid="SideNav_AccountSwitcher_Button"><span>演示账号</span><span>@' +
    name +
    '</span></button></header>'
  )
}
const display = async (html, target = x) =>
  target.evaluate((value) => {
    document.body.innerHTML = value
  }, html)
try {
  await ctx.addCookies([
    {
      name: 'offline_session',
      value: 'synthetic-test',
      domain: '.x.com',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Strict',
    },
  ])
  await ctx.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url())
    if (!url.protocol.startsWith('http')) return route.continue()
    const headers = {
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Origin': 'https://x.com',
      'Access-Control-Allow-Headers':
        'authorization,content-type,x-csrf-token,x-twitter-active-user,x-twitter-auth-type,x-twitter-client-language',
      'Access-Control-Allow-Methods': 'POST,GET,OPTIONS',
    }
    const send = (body) => route.fulfill({ status: 200, json: body, headers })
    if (url.href === 'https://x.com/compose/post/unsent/drafts')
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<meta charset="utf-8"><main><div role="dialog"><div role="tablist"><span role="tab" aria-selected="true">未发送的帖子</span></div><div role="button">春风吹过青石桥</div></div></main>',
      })
    if (url.href === 'https://x.com/home')
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<html lang="zh"><title>本地接口替身</title><body>' + nav(author) + '</body></html>',
        headers: { 'Set-Cookie': 'ct0=synthetic-non-secret; Secure; SameSite=Strict; Path=/' },
      })
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (url.hostname === 'x.com' && url.pathname === '/favicon.ico') return route.fulfill({ status: 204 })
    if (
      !['x.com', 'upload.x.com'].includes(url.hostname) ||
      request.headers()['x-csrf-token'] !== 'synthetic-non-secret'
    ) {
      blocked.push(url.pathname)
      return route.abort()
    }
    if (url.pathname === '/i/api/1.1/account/settings.json') {
      legacyCalls++
      return route.fulfill({ status: 404, headers })
    }
    if (!(await request.headerValue('cookie'))?.includes('offline_session=synthetic-test')) {
      blocked.push('missing synthetic browser session')
      return route.fulfill({ status: 401, headers })
    }
    sessionRequests++
    if (url.hostname === 'upload.x.com' && url.pathname === '/i/media/upload.json') {
      const command = url.searchParams.get('command')
      ops.push(command)
      if (command === 'INIT') return send({ media_id_string: String(++media) })
      if (command === 'APPEND') return route.fulfill({ status: 204, headers })
      if (command === 'FINALIZE') return send({ media_id_string: String(media) })
    }
    const op = url.pathname.split('/').at(-1)
    ops.push(op)
    const variables =
      request.method() === 'POST'
        ? request.postDataJSON()?.variables
        : JSON.parse(url.searchParams.get('variables') ?? '{}')
    if (op === 'ArticleEntityDraftCreate') {
      article = variables
      return send({
        data: { articleentity_create_draft: { article_entity_results: { result: { rest_id: aid } } } },
      })
    }
    if (op === 'ArticleEntityUpdateCoverMedia') {
      cover = variables.coverMedia.media_id
      return send({ data: { articleentity_update_cover_media: { rest_id: aid } } })
    }
    if (op === 'ArticleEntityResultByRestId')
      return send({
        data: {
          article_results: { result: { rest_id: aid, ...article, cover_media: { media_id: cover } } },
        },
      })
    if (op === 'CreateDraftTweet') {
      if (holdPost) await holdPost
      if (rejectPost) return route.fulfill({ status: 403, json: {}, headers })
      if (missingReceipt) return send({ data: { tweet_create_draft: { success: true } } })
      post = variables.post_tweet_request
      return send({ data: { create_draft_tweet: { draft_tweet_id: pid } } })
    }
    if (op === 'FetchDraftTweets')
      return send({
        data: {
          viewer: { rest_id: accountId, draft_tweets: [{ rest_id: pid, post_tweet_request: post }] },
        },
      })
    blocked.push(url.pathname)
    return route.abort()
  })
  await page.goto(origin + 'index.html')
  await page.bringToFront()
  await page.getByText('从一份草稿开始').waitFor()
  await page.locator('.xChip.missing').waitFor()
  await page.locator('.xChip').click()
  await button('打开 X 登录').waitFor()
  await x.goto('https://x.com/home')
  await page.getByText('已连接 @' + author, { exact: true }).waitFor()
  assert.equal(legacyCalls, 0)
  assert.equal(sessionRequests, 0)
  await screenshot('account')
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (v) => {
        window.testInfo = v
      },
    })
  })
  await button('复制诊断信息').click()
  await button('已复制').waitFor()
  const diagnostics = await page.evaluate(() => window.testInfo)
  assert.match(diagnostics, /identity=local-account-visible/)
  assert.doesNotMatch(diagnostics, /draft_test|synthetic|ct0|offline_session/)
  const other = await ctx.newPage()
  await other.goto('https://x.com/home')
  await display(nav('wrong_account'), other)
  await page.bringToFront()
  assert.match((await localRpc('ui.connect')).connection.detail, /不同账号/)
  await display('<main>Article Editor</main>', other)
  assert.equal((await localRpc('ui.connect')).account, author)
  await other.close()
  await display('<header><button aria-label="账号菜单"><span>@draft_test</span></button></header>')
  assert.equal((await localRpc('ui.connect')).account, author)
  await display(nav(author))
  await ctx.clearCookies({ name: 'ct0' })
  assert.match((await localRpc('ui.connect')).connection.detail, /防伪信息/)
  await x.reload()
  assert.equal((await localRpc('ui.connect')).account, author)
  assert.equal(legacyCalls, 0)
  assert.equal(sessionRequests, 0)
  await button('完成').click()
  assert.equal((await localRpc('status')).account, author)
  await button('连接 Agent').click()
  await button('开启本机连接').click()
  await page.waitForFunction(
    async () => {
      const r = await chrome.runtime.sendMessage({ channel: 'draftlane-ui', method: 'status' })
      return r.result.active || r.result.error
    },
    {},
    { timeout: 13000 },
  )
  const socket = join(testHome, '.draftlane/agent.sock')
  for (let i = 0; i < 80 && !existsSync(socket); i++) await new Promise((r) => setTimeout(r, 50))
  if (!existsSync(socket))
    console.log(
      'Native host diagnosis',
      await localRpc('status'),
      process.execPath,
      socket.length,
      existsSync(launchLog) ? readFileSync(launchLog, 'utf8').slice(-450) : 'Not launched',
    )
  assert.equal(existsSync(socket), true, 'Temporary native host not available')
  await mcp.connect(transport)
  assert.equal((await call('draftlane_status')).active, true)
  const added = await call('draft_import_files', {
    files: [{ path: resolve(fixture, 'article.md') }, { path: resolve(fixture, 'post.txt') }],
  })
  assert.equal(added.added, 2)
  assert.equal((await call('draft_list')).total, 2)
  await button('完成').click()
  await page.waitForFunction(() => document.querySelectorAll('.entry').length === 2)
  const d = added.items.map((v) => v.draft),
    refs = d.map(({ id, version }) => ({ id, version }))
  assert.equal((await call('draft_preview', { id: refs[0].id })).blocks.length, 74)
  const full = await localRpc('draft.get', { id: refs[0].id, includeAssets: true })
  assert.equal(full.assets.length, 3)
  const checked = await localRpc('ui.connect')
  assert.equal(checked.account, author)
  await button('批量选择').click()
  await page.getByText('全选', { exact: true }).click()
  await page.locator('.batchBar .primary').click()
  await page.locator('.planRow').first().waitFor()
  assert.equal(await page.locator('.planRow').count(), 2)
  assert.equal(await page.locator('.modalFooter .primary').isDisabled(), true)
  await screenshot('batch')
  await button('返回').click()
  const plan = await call('sync_plan', { items: refs, account: author })
  assert.equal(plan.ready, true)
  assert.equal(plan.warnings, 2)
  const request = { token: plan.token, account: author, ackWarnings: true }
  assert.match(await call('sync_run', request, true), /授权/)
  await button('连接 Agent').click()
  await button('允许 @' + author + ' 15 分钟').click()
  await button('撤销授权').waitFor()
  await button('完成').click()
  const j = await call('sync_run', request)
  let status
  for (let i = 0; i < 100; i++) {
    status = await call('sync_get', { id: j.id })
    if (status.done) break
    await new Promise((r) => setTimeout(r, 80))
  }
  assert.ok(status?.done, 'job timeout')
  assert.equal(
    status.items.every((r) => r.status === 'verified'),
    true,
    JSON.stringify(status.items),
  )
  assert.equal(article.content_state.blocks.length, 74)
  assert.equal(cover, '3')
  assert.equal(post.status, readFileSync(resolve(fixture, 'post.txt'), 'utf8').trim())
  assert.deepEqual(ops, [
    ...Array(3).fill(['INIT', 'APPEND', 'FINALIZE']).flat(),
    'ArticleEntityDraftCreate',
    'ArticleEntityUpdateCoverMedia',
    'ArticleEntityResultByRestId',
    'CreateDraftTweet',
    'FetchDraftTweets',
  ])
  await button('退出多选').click()
  await button('同步记录').click()
  await page.locator('.syncOverview.complete').waitFor()
  await page.locator('dialog').getByRole('button', { name: '查看结果' }).click()
  await page.locator('.jobRow .track').first().waitFor()
  await button('打开 X 文章草稿').waitFor()
  await button('打开 X 帖子草稿箱').waitFor()
  assert.equal(
    await page.locator('dialog .jobRow .status.verified').filter({ hasText: '同步成功' }).count(),
    2,
  )
  await screenshot('sync-batch')
  await button('完成').click()
  assert.deepEqual(blocked, [])
  const again = await call('sync_plan', { items: refs, account: author })
  assert.equal(again.ready, false)
  await display(nav('another_user'))
  assert.match(await call('sync_verify', refs[1], true), /切换/)
  await page.locator('.xChip').click()
  await button('重新检测').click()
  await page.getByText('已连接 @another_user', { exact: true }).waitFor()
  assert.ok(!(await localRpc('status')).grantUntil, 'account change must revoke agent grant')
  await display('<article>' + nav('not_me') + '</article>')
  await button('重新检测').click()
  await page.getByText('暂时无法确认登录账号', { exact: true }).waitFor()
  assert.equal((await localRpc('status')).canSync, false)
  await x.evaluate(() => {
    const link = document.createElement('a')
    link.href = '/local_hint'
    link.dataset.testid = 'AppTabBar_Profile_Link'
    link.textContent = 'Profile'
    document.body.append(link)
  })
  await button('重新检测').click()
  await page.getByText('网页显示 @local_hint', { exact: true }).waitFor()
  assert.equal((await localRpc('status')).canSync, false)
  assert.equal((await call('draftlane_status')).connection.pageHint, undefined)
  await screenshot('account-error')
  await button('完成').click()
  const local = await localRpc('draft.create', { input: { kind: 'post', source: '窗口旁有一杯咖啡。' } })
  await page.locator('.entryButton').filter({ hasText: '窗口旁' }).click()
  await button('连接 X 存草稿').click()
  await display(nav(author))
  await button('重新检测').click()
  await button('继续检查草稿').click()
  await button('保存 1 份草稿').waitFor()
  let releasePost
  holdPost = new Promise((resolve) => {
    releasePost = resolve
  })
  await button('保存 1 份草稿').click()
  await page.locator('dialog .syncOverview.working').waitFor()
  await page.locator('dialog .track').getByText('正在创建 X 草稿').waitFor()
  await screenshot('sync-progress')
  await button('后台运行').click()
  await page.locator('.jobStrip').getByText('同步详情').waitFor()
  releasePost()
  await page.locator('.jobStrip').getByText('同步结果').click()
  await page.locator('dialog .syncOverview.complete').waitFor()
  await button('打开 X 帖子草稿箱').waitFor()
  assert.equal(await page.locator('dialog .syncHero strong').innerText(), '同步成功')
  await screenshot('sync-result')
  await button('完成').click()
  assert.equal((await localRpc('draft.get', { id: local.draft.id })).status, 'verified')
  rejectPost = true
  await localRpc('draft.create', { input: { kind: 'post', source: '这是一份被明确拒绝的本地测试。' } })
  await page.locator('.entryButton').filter({ hasText: '明确拒绝' }).click()
  await button('存到 X 草稿').click()
  await page.locator('dialog .syncOverview.attention').waitFor()
  assert.match(await page.locator('dialog').innerText(), /403/)
  assert.equal(await page.locator('.track .warn').count(), 2)
  await page.setViewportSize({ width: 380, height: 820 })
  assert.doesNotMatch(await page.locator('dialog').innerText(), /同步成功/)
  await screenshot('sync-error')
  await button('完成').click()
  rejectPost = false
  missingReceipt = true
  await page.setViewportSize({ width: 1120, height: 840 })
  const unconfirmed = await localRpc('draft.create', { input: { kind: 'post', source: '春风吹过青石桥' } })
  await page.locator('.entryButton').filter({ hasText: '春风吹过青石桥' }).click()
  await button('存到 X 草稿').click()
  await button('核对 X 草稿箱').waitFor()
  assert.equal((await localRpc('draft.get', { id: unconfirmed.draft.id })).status, 'uncertain')
  assert.doesNotMatch(await page.locator('dialog').innerText(), /已创建 X 草稿|已建稿 0|同步成功/)
  const listTab = await ctx.newPage()
  await listTab.goto('https://x.com/compose/post/unsent/drafts')
  await page.bringToFront()
  const previousWrites = ops.filter((op) => op === 'CreateDraftTweet').length
  await button('核对 X 草稿箱').click()
  await page.locator('dialog .syncOverview.complete').waitFor()
  assert.equal(await page.locator('dialog .syncHero strong').innerText(), '同步成功')
  assert.doesNotMatch(await page.locator('dialog').innerText(), /草稿箱找到|已确认内容存在|未取得编号/)
  assert.equal(await page.locator('dialog .track[open]').count(), 0)
  assert.equal((await localRpc('draft.get', { id: unconfirmed.draft.id })).status, 'present')
  assert.equal(ops.filter((op) => op === 'CreateDraftTweet').length, previousWrites)
  await page.setViewportSize({ width: 380, height: 820 })
  await screenshot('reconciled')
  await button('完成').click()
  await page.locator('.activity .status.present').filter({ hasText: '同步成功' }).waitFor()
  assert.doesNotMatch(await page.locator('.activity').innerText(), /未取得编号|已确认内容存在/)
  await page.setViewportSize({ width: 1120, height: 840 })
  await button('批量选择').click()
  await page.getByLabel('按状态筛选').selectOption('synced')
  await page.locator('.entries .status.present').waitFor()
  assert.ok((await page.locator('.entries .status.verified').count()) > 0)
  assert.equal(await page.locator('.entries .status.error').count(), 0)
  await listTab.close()
  console.log(
    'PASS · missing receipt, no matching ID, read-only UI reconciliation persisted in original job, no duplicate write',
  )
  await x.close()
  await page.locator('.xChip.missing').waitFor()
  assert.equal((await localRpc('status')).canSync, false)
  assert.equal(ops.filter((n) => n === 'CreateDraftTweet').length, 4)
  assert.equal(legacyCalls, 0)
  assert.equal(sessionRequests, ops.length)
  console.log(
    'PASS · 0 account/settings requests; ' +
      sessionRequests +
      ' draft/media requests carried synthetic HttpOnly session; conflict, missing CSRF, editor tab and misleading profile rejected',
  )
  assert.deepEqual(blocked, [])
  console.log(
    'PASS · auto-detect, account switch and grant revocation, missing tab, login recovery, one-click and batch reports, progress, HTTP 403, no replay',
  )
  await localRpc('ui.agent', { enabled: false })
  assert.deepEqual(problems, [
    'Failed to load resource: the server responded with a status of 403 (Forbidden)',
  ])
  console.log(
    'PASS · MCP client + OS native host + MV3 + X isolated-world adapter via intercepted synthetic HTTPS; 2 public samples, 3 images, zero external connections',
  )
} catch (e) {
  console.error(
    (
      await page
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-260),
    { problems, ops, blocked },
  )
  await screenshot('system-failure').catch(() => {})
  throw e
} finally {
  await mcp.close().catch(() => {})
  await ctx.close()
  rmSync(work, { recursive: true, force: true })
}
