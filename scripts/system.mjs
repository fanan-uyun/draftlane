// Runs the complete MCP -> Native Messaging -> MV3 -> isolated content script path.
// This temporary profile has its own registered host. All HTTPS requests are intercepted.
// The extension JS is the release build. Only this test copy pre-grants the X and Rico MD hosts and cookies permission
// to keep the automated test independent of Chrome permission prompt interactions.
import { mkdtempSync, readFileSync, mkdirSync, existsSync, writeFileSync, rmSync, cpSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
import { checkRicoPaste } from './paste.mjs'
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
manifest.permissions.push('cookies')
delete manifest.optional_permissions
writeFileSync(manifestPath, JSON.stringify(manifest))
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  locale: 'zh-CN',
  colorScheme: 'light',
  viewport: { width: 1440, height: 950 },
  args: [
    '--disable-gpu',
    '--no-proxy-server',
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
const mediaRoutes = []
const segments = []
// A valid, reproducible RGB PNG over the 4 MiB media segment boundary.
// Exercise the actual browser decoder and message transport without personal assets.
function largeImage() {
  const width = 1450,
    height = 1000
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const stride = 1 + width * 3
  const pixels = Buffer.alloc(height * stride, 180)
  for (let r = 0; r < height; r++) pixels[r * stride] = 0
  const chunk = (tag, bytes) => {
    const b = Buffer.alloc(12 + bytes.length)
    b.writeUInt32BE(bytes.length)
    b.write(tag, 4, 'ascii')
    bytes.copy(b, 8)
    b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4)
    return b
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
let rejectWorkerMedia = false
let nativeDrafts
let missingReceipt = false
let delayedPost
let holdPost,
  rejectPost = false
let viewerAccount = author,
  viewerId = accountId,
  viewerCalls = 0,
  viewerCode = 200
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
    // Chromium attaches cookies AFTER Playwright intercepts worker requests.
    // Check the worker's credentials mode at the fetch boundary below.
    if (
      !request.serviceWorker() &&
      !(await request.headerValue('cookie'))?.includes('offline_session=synthetic-test')
    ) {
      blocked.push('missing synthetic browser session')
      return route.fulfill({ status: 401, headers })
    }
    if (url.pathname.endsWith('/Viewer')) {
      assert.equal(request.method(), 'GET')
      assert.equal(url.origin, 'https://x.com')
      viewerCalls++
      if (viewerCode !== 200) return route.fulfill({ status: viewerCode, json: {}, headers })
      return send({
        data: {
          viewer: { user_results: { result: { rest_id: viewerId, core: { screen_name: viewerAccount } } } },
        },
      })
    }
    sessionRequests++
    if (url.hostname === 'upload.x.com' && url.pathname === '/i/media/upload.json') {
      const command = url.searchParams.get('command')
      ops.push(command)
      mediaRoutes.push(request.serviceWorker() ? 'background' : 'page')
      if (rejectWorkerMedia && request.serviceWorker())
        return route.fulfill({
          status: 403,
          json: { errors: [{ code: 220, message: 'private fixture' }] },
          headers,
        })
      if (command === 'INIT') return send({ media_id_string: String(++media) })
      if (command === 'APPEND') {
        segments.push(url.searchParams.get('segment_index'))
        return route.fulfill({ status: 204, headers })
      }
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
      if (rejectPost === 226) return send({ data: {}, errors: [{ code: 226, message: 'private test' }] })
      if (rejectPost === 344 || rejectPost === 'partial344')
        return send({
          data: rejectPost === 344 ? {} : { tweet_create_draft: { success: true } },
          errors: [{ extensions: { code: 344 }, message: 'private limit details' }],
        })
      if (rejectPost) return route.fulfill({ status: 403, json: {}, headers })
      if (missingReceipt) return send({ data: { tweet_create_draft: { success: true } } })
      post = variables.post_tweet_request
      return send({ data: { create_draft_tweet: { draft_tweet_id: pid } } })
    }
    if (op === 'FetchDraftTweets' && nativeDrafts)
      return send({ data: { viewer: { draft_list: { response_data: nativeDrafts } } } })
    if (op === 'FetchDraftTweets' && delayedPost)
      return send({
        data: {
          viewer: {
            draft_tweets: [
              {
                draft_tweet_results: {
                  result: {
                    draft_tweet: {
                      draft_tweet_id_str: '2136000000000000009',
                      post_tweet_request: delayedPost,
                    },
                  },
                },
              },
            ],
          },
        },
      })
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
  // Losing the navigation during SPA rendering must not confer authority or
  // reset a valid grant if the same identity returns within the grace period.
  const originalGrant = (await call('draftlane_status')).grantUntil
  assert.ok(originalGrant > Date.now())
  await display('<main>编辑器</main>')
  const waiting = await localRpc('ui.connect')
  assert.equal(waiting.connection.phase, 'waiting')
  assert.equal(waiting.connection.previous, author)
  assert.equal(waiting.account, undefined)
  assert.equal((await localRpc('status')).canSync, false)
  const suspended = await call('draftlane_status')
  assert.equal(suspended.connection.previous, undefined)
  assert.equal(suspended.canSync, false)
  assert.ok(!suspended.grantUntil)
  await page.locator('.xChip.waiting').click()
  await page.getByText('等待 X 账号导航恢复', { exact: true }).waitFor()
  await screenshot('account-waiting')
  await display(nav(author))
  await page.getByText('已连接 @' + author, { exact: true }).waitFor()
  assert.equal((await call('draftlane_status')).grantUntil, originalGrant)
  await button('完成').click()
  await display(
    '<header><button data-testid="SideNav_AccountSwitcher_Button" aria-label="账号菜单，@' +
      author +
      '">头像</button></header>',
  )
  assert.equal((await localRpc('ui.connect')).account, author)
  await display('<main>载入中</main>')
  const rendering = localRpc('ui.connect')
  await new Promise((r) => setTimeout(r, 150))
  await display(nav(author))
  assert.equal((await rendering).account, author)
  assert.equal((await call('draftlane_status')).grantUntil, originalGrant)
  assert.equal(sessionRequests, 0)
  console.log(
    'PASS · temporary loss of navigation pauses all writes, automatic recheck restores the same unextended grant, compact account button and short render supported',
  )
  // Simulate a slow navigation without waiting thirty seconds. The original
  // grant must not become usable again even when the same account returns.
  await display('<main>Loading</main>')
  assert.equal((await localRpc('ui.connect')).connection.phase, 'waiting')
  await page.evaluate(async () => {
    const { connection } = await chrome.storage.session.get('connection')
    await chrome.storage.session.set({ connection: { ...connection, waitingSince: Date.now() - 31000 } })
  })
  await display(nav(author))
  const expired = await localRpc('ui.connect')
  assert.equal(expired.account, author)
  assert.ok(!expired.grantUntil)
  assert.equal((await call('draftlane_status')).canSync, false)
  await localRpc('ui.grant', { account: author, enabled: true })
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
  await page.locator('.entries .noRows').waitFor()
  assert.equal((await call('draft_list', { folder: 'drafts' })).total, 0)
  assert.equal((await call('draft_list', { folder: 'created' })).total, 2)
  assert.equal((await call('draft_list')).total, 2)
  await button('已建稿').click()
  await page.waitForFunction(() => document.querySelectorAll('.entries .status.verified').length === 2)
  await button('文章').click()
  assert.equal(await page.locator('.entryButton').count(), 1)
  await button('帖子').click()
  assert.equal(await page.locator('.entryButton').count(), 1)
  await button('全部').click()
  await page.getByLabel('搜索草稿').fill('潮汐')
  assert.equal(await page.locator('.entryButton').count(), 1)
  await page.getByLabel('搜索草稿').fill('')
  await button('批量选择').click()
  assert.equal(await page.locator('.batchBar .primary').count(), 0)
  await button('退出多选').click()
  await screenshot('created-folder')
  await button('批量选择').click()
  await page.locator('.entries input').first().check()
  await button('批量删除').click()
  await button('确认删除').click()
  await page.waitForFunction(() => document.querySelectorAll('.entries .entry').length === 1)
  await button('回收站').click()
  await button('恢复').click()
  await button('确认恢复').click()
  await page.locator('.entries .noRows').waitFor()
  await page.locator('.libraryHead').getByText('返回已建稿').click()
  await page.waitForFunction(() => document.querySelectorAll('.entries .status.verified').length === 2)
  const restored = (await call('draft_list', { folder: 'created' })).items
  for (const ref of refs) ref.version = restored.find((row) => row.id === ref.id).version
  await button('草稿库').click()
  await page.locator('.entries .noRows').waitFor()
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
  await display('<header aria-hidden="true">' + nav(author) + '</header><main>编辑器</main>')
  assert.equal((await localRpc('ui.connect')).connection.phase, 'waiting')
  await display(nav('another_user'))
  await page.locator('.xChip').click()
  await page.getByText('已连接 @another_user', { exact: true }).waitFor()
  assert.ok(!(await localRpc('status')).grantUntil, 'account change must revoke agent grant')
  await display('<button data-testid="loginButton">登录</button>' + nav(author))
  const signedOut = await localRpc('ui.connect')
  assert.equal(signedOut.connection.phase, 'failed')
  assert.match(signedOut.connection.detail, /登录或验证/)
  assert.equal((await localRpc('status')).canSync, false)
  await display('<article>' + nav('not_me') + '</article>')
  await button('重新检测').click()
  await page.getByText('等待 X 账号导航恢复', { exact: true }).waitFor()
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
  // An extension-created tab can navigate before Playwright can intercept
  // its first request. Defer only that navigation until the mock is attached.
  await page.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs)
    chrome.tabs.create = (opts) => {
      window.homeOptions = opts
      chrome.tabs.create = create
      return create({ ...opts, url: 'about:blank' })
    }
  })
  const homePromise = ctx.waitForEvent('page')
  await button('后台打开 X 首页').click()
  const home = await homePromise
  const opts = await page.evaluate(() => window.homeOptions)
  assert.deepEqual(opts, { url: 'https://x.com/home', active: false })
  await home.goto(opts.url)
  await page.getByText('已连接 @' + author, { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.hidden), false)
  assert.equal(home.url(), 'https://x.com/home')
  await home.close()
  await page.locator('.xChip.waiting').waitFor()
  console.log(
    'PASS · background homepage recovers identity without navigating the editor, login screen and hidden or misleading account links never authorize a write',
  )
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
  await page.locator('.folders button[aria-pressed=true]').filter({ hasText: '已建稿' }).waitFor()
  await button('草稿库').click()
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
  await page.setViewportSize({ width: 1120, height: 840 })
  rejectPost = 226
  const rejected = await localRpc('draft.create', {
    input: { kind: 'post', source: '**受限帖**正文', format: 'markdown' },
  })
  await page.locator('.entryButton').filter({ hasText: '受限帖' }).click()
  const rejectionStart = ops.length
  await button('存到 X 草稿').click()
  await page.locator('dialog input[type=checkbox]').check()
  await button('保存 1 份草稿').click()
  await page.locator('dialog .syncHero strong').filter({ hasText: 'X 拒绝建稿（226）' }).waitFor()
  assert.doesNotMatch(await page.locator('dialog').innerText(), /协议错误|待确认|private test|同步成功/)
  assert.equal((await localRpc('draft.get', { id: rejected.draft.id })).status, 'error')
  await page.setViewportSize({ width: 380, height: 820 })
  await button('复制帖子正文').click()
  await button('打开 X 写帖页').waitFor()
  await screenshot('post-226')
  await button('手动确认').click()
  await page.getByRole('radio', { name: '已保存到 X' }).check()
  await button('确认更新状态').click()
  await page.locator('dialog .syncOverview.complete').waitFor()
  assert.equal((await localRpc('draft.get', { id: rejected.draft.id })).status, 'confirmed')
  assert.deepEqual(ops.slice(rejectionStart), ['CreateDraftTweet'])
  await button('完成').click()
  await page.setViewportSize({ width: 1120, height: 840 })
  await page.locator('.folders button[aria-pressed=true]').filter({ hasText: '已建稿' }).waitFor()
  await button('草稿库').click()
  console.log(
    'PASS · 226 rejection, local post recovery, explicit manual confirmation, no lookup or replay',
  )
  rejectPost = false
  missingReceipt = true
  await page.setViewportSize({ width: 1120, height: 840 })
  const unconfirmed = await localRpc('draft.create', { input: { kind: 'post', source: '春风吹过青石桥' } })
  await page.locator('.entryButton').filter({ hasText: '春风吹过青石桥' }).click()
  await button('存到 X 草稿').click()
  await button('核对 X 草稿箱').waitFor()
  assert.equal((await localRpc('draft.get', { id: unconfirmed.draft.id })).status, 'uncertain')
  assert.doesNotMatch(await page.locator('dialog').innerText(), /已创建 X 草稿|已建稿 0|同步成功/)
  // Simulate the old serialized error in this disposable profile only.
  const oldDraft = await localRpc('draft.get', { id: unconfirmed.draft.id })
  const beforeLegacy = ops.length
  await button('完成').click()
  await page.evaluate(
    (jobId) =>
      new Promise((resolve, reject) => {
        const db = indexedDB.open('draftlane-1')
        db.onerror = () => reject(db.error)
        db.onsuccess = () => {
          const tx = db.result.transaction('jobs', 'readwrite')
          const jobs = tx.objectStore('jobs')
          const req = jobs.get(jobId)
          req.onsuccess = () => {
            const row = req.result.items[0]
            row.detail = 'X 返回协议错误 226。请检查网页接口兼容性。 无法识别 X 返回的草稿列表。'
            row.steps.at(-1).detail = row.detail
            jobs.put(req.result)
          }
          tx.oncomplete = () => {
            db.result.close()
            resolve()
          }
          tx.onabort = () => reject(tx.error)
        }
      }),
    oldDraft.job,
  )
  await button('核对与确认').click()
  await page.locator('.syncHero strong').filter({ hasText: 'X 返回 226，需核对' }).waitFor()
  await button('复制帖子正文').click()
  await button('打开 X 写帖页').waitFor()
  assert.equal((await localRpc('draft.get', { id: oldDraft.id })).status, 'uncertain')
  assert.equal(ops.length, beforeLegacy)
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
  await page.locator('.folders button[aria-pressed=true]').filter({ hasText: '已建稿' }).waitFor()
  await button('批量选择').click()
  await page.getByLabel('按状态筛选').selectOption('synced')
  await page.locator('.entries .status.present').waitFor()
  assert.ok((await page.locator('.entries .status.verified').count()) > 0)
  assert.equal(await page.locator('.entries .status.error').count(), 0)
  await listTab.close()
  console.log(
    'PASS · missing receipt, no matching ID, read-only UI reconciliation persisted in original job, no duplicate write',
  )
  await page.getByLabel('按状态筛选').selectOption('')
  await button('退出多选').click()
  await button('草稿库').click()
  await page.locator('.entries .status.error').waitFor()
  assert.equal(await page.locator('.entries .entry').count(), 1)
  for (const saved of [false, true]) {
    const source = saved ? '侧栏人工核对保存' : '工作台人工核对未建稿'
    const item = await localRpc('draft.create', { input: { kind: 'post', source } })
    await page.locator('.entryButton').filter({ hasText: source }).click()
    await button('存到 X 草稿').click()
    await button('手动确认').waitFor()
    const before = await localRpc('draft.get', { id: item.draft.id })
    assert.equal(before.status, 'uncertain')
    const requests = ops.length
    if (saved) {
      await button('完成').click()
      await page.setViewportSize({ width: 360, height: 780 })
      await page.goto(origin + 'index.html?side=1')
      await button('核对与确认').click()
    } else {
      await button('全部记录').click()
    }
    await button('手动确认').click()
    assert.ok(await button('确认更新状态').isDisabled())
    await page.getByRole('radio', { name: saved ? '已保存到 X' : '确认未建稿' }).check()
    await button('确认更新状态').scrollIntoViewIfNeeded()
    if (saved) await screenshot('manual-confirmation')
    await button('确认更新状态').click()
    const row = page.locator('dialog .jobRow').filter({ hasText: source })
    await row.getByText(saved ? '手动确认 · 无编号' : /已手动确认.*未建稿/).waitFor()
    assert.equal(await row.getByRole('button', { name: '手动确认' }).count(), 0)
    const status = saved ? 'confirmed' : 'local'
    const result = await localRpc('draft.get', { id: item.draft.id })
    assert.equal(result.status, status)
    const management = await localRpc('draft.list', { folder: saved ? 'created' : 'drafts', q: source })
    assert.equal(management.total, 1)
    assert.equal(result.remote, undefined)
    assert.equal((await localRpc('sync.get', { id: before.job })).items[0].status, status)
    if (saved) await page.locator('dialog .syncOverview.complete').waitFor()
    await page.reload()
    await button(saved ? '打开 X 草稿箱' : '存到 X 草稿').waitFor()
    if (saved) await page.locator('.activity .status.confirmed').waitFor()
    assert.equal(ops.length, requests)
    if (saved) {
      await page.locator('.activity').getByText('查看结果').click()
      await button('补查编号').click()
      await page.locator('dialog .jobRow [role=alert]').filter({ hasText: '已保留原确认结果' }).waitFor()
      await page.locator('dialog .syncOverview.complete').waitFor()
      delayedPost = { status: source, media_ids: [] }
      await button('补查编号').click()
      await page.getByText('X 草稿编号 2136000000000000009').waitFor()
      assert.deepEqual(ops.slice(requests), ['FetchDraftTweets', 'FetchDraftTweets'])
      assert.equal((await localRpc('draft.get', { id: item.draft.id })).status, 'verified')
      await button('完成').click()
      await button('返回列表').click()
      await page.locator('.entries .entryButton').filter({ hasText: source }).waitFor()
      await screenshot('created-side')
      await button('草稿库').click()
      await page.locator('.entries .status.error').waitFor()
      assert.equal(await page.locator('.entries .entryButton').filter({ hasText: source }).count(), 0)
      await button('已建稿').click()
      await page.locator('.entries .entryButton').filter({ hasText: source }).click()
      await button('更多操作').click()
      await button('另存副本').click()
      await button('存到 X 草稿').waitFor()
      await button('返回列表').click()
      await page.locator('.folders button[aria-pressed=true]').filter({ hasText: '草稿库' }).waitFor()
      await page.locator('.entries .entryButton').filter({ hasText: source }).waitFor()
      assert.equal((await localRpc('draft.list', { folder: 'created', q: source })).total, 1)
      assert.equal((await localRpc('draft.list', { folder: 'drafts', q: source })).total, 1)
    }
  }
  console.log(
    'PASS · separate created folder for agent batch, single sync and manual confirmation in studio and side panel',
  )
  console.log(
    'PASS · manual saved/missing decisions in side panel and history survive reload, no X requests',
  )
  delayedPost = undefined
  await page.setViewportSize({ width: 1120, height: 840 })
  await page.goto(origin + 'index.html')
  await page.locator('.xChip').click()
  const longSetting = page.getByRole('checkbox', { name: /使用长帖/ })
  await longSetting.waitFor()
  if (!(await longSetting.isChecked())) await longSetting.click()
  await page.waitForFunction(() => document.querySelector('dialog .agree input')?.checked)
  await button('完成').click()
  await page.reload()
  assert.equal((await localRpc('status')).longPosts, true)
  const group = []
  for (let n = 1; n <= 3; n++) {
    const result = await localRpc('draft.create', {
      input: { kind: 'post', source: '续传样本' + n + ' 这是一份长帖 '.repeat(50) },
    })
    assert.equal(result.check.warnings, 0)
    const { id, version } = result.draft
    group.push({ id, version })
  }
  const batchPlan = await localRpc('sync.plan', { items: group, account: author })
  assert.equal(batchPlan.warnings, 0)
  const batchJob = await localRpc('sync.run', { account: author, token: batchPlan.token })
  await button('同步记录').click()
  const resume = button('继续未提交的 2 份')
  await resume.waitFor()
  const paused = await localRpc('sync.get', { id: batchJob.id })
  assert.deepEqual(
    paused.items.map((i) => i.status),
    ['uncertain', 'local', 'local'],
  )
  await screenshot('resume-batch')
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto(origin + 'index.html?side=1')
  await button('同步记录').or(button('更多操作')).first().waitFor()
  if (await button('更多操作').isVisible()) await button('更多操作').click()
  await button('同步记录').click()
  await resume.waitFor()
  await screenshot('resume-side')
  await resume.click()
  await button('保存 2 份草稿').waitFor()
  assert.equal(await page.locator('dialog .planRow').count(), 2)
  assert.doesNotMatch(await page.locator('dialog').innerText(), /超过普通帖|续传样本1/)
  await page.getByRole('checkbox', { name: /已受理帖子/ }).check()
  await screenshot('resume-plan')
  await button('保存 2 份草稿').click()
  await page.locator('dialog .syncOverview.attention').filter({ hasText: '待确认 2 份' }).waitFor()
  assert.equal((await localRpc('sync.get', { id: batchJob.id })).remaining, 0)
  for (const item of group) assert.equal((await localRpc('draft.get', { id: item.id })).status, 'uncertain')
  await button('完成').click()
  console.log(
    'PASS · per-account long posts, interrupted batch, explicit resume without replay and no false success',
  )
  await x.close()
  await page.locator('.xChip.missing').waitFor()
  assert.equal((await localRpc('status')).canSync, false)
  assert.equal(ops.filter((n) => n === 'CreateDraftTweet').length, 10)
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
  // No X tabs remain. The opt-in must work from the service worker alone.
  assert.equal(viewerCalls, 0)
  const worker = ctx.serviceWorkers().find((w) => w.url() === origin + 'background.js')
  assert.ok(worker)
  await worker.evaluate(() => {
    const send = self.fetch
    self.fetch = (url, init) => {
      if (
        !['https://x.com', 'https://upload.x.com'].includes(new URL(url).origin) ||
        init.credentials !== 'include' ||
        init.redirect !== 'error' ||
        new Headers(init.headers).has('cookie')
      )
        throw Error('Unexpected worker transport')
      return send(url, init)
    }
  })
  assert.equal((await localRpc('status')).sessionMode, false)
  await ctx.addCookies([
    { name: 'twid', value: 'u%3D' + accountId, domain: '.x.com', path: '/', secure: true },
  ])
  await page.locator('.xChip.missing').click()
  await button('开启会话核验').click()
  await page.getByText('已连接 @' + author, { exact: true }).waitFor()
  const verified = await localRpc('status')
  assert.equal(verified.connection.via, 'viewer')
  assert.equal(verified.connection.mediaRoute, 'background')
  assert.equal(verified.sessionMode, true)
  assert.equal(viewerCalls, 1)
  assert.equal((await localRpc('ui.probe')).account, author)
  assert.equal(viewerCalls, 1)
  await screenshot('session-mode')
  assert.doesNotMatch(
    JSON.stringify(await call('draftlane_status')),
    /twid|ct0|synthetic|offline_session|200000000000001/,
  )
  await button('完成').click()
  missingReceipt = false
  const noTabPost = await localRpc('draft.create', { input: { kind: 'post', source: '无标签页会话测试' } })
  const noTabArticle = await localRpc('draft.create', {
    input: {
      kind: 'article',
      source: '# 后台会话文章\n\n正文\n\n![示例](flow.png)',
      cover: 'cover.png',
      assets: full.assets,
    },
  })
  const localPlan = await localRpc('sync.plan', {
    account: author,
    items: [noTabPost, noTabArticle].map(({ draft }) => ({ id: draft.id, version: draft.version })),
  })
  const beforeWrites = ops.length
  assert.ok(localPlan.ready)
  const noTabJob = await localRpc('sync.run', {
    account: author,
    token: localPlan.token,
    ackWarnings: true,
  })
  for (let i = 0; i < 100; i++) {
    if ((await localRpc('sync.get', { id: noTabJob.id })).done) break
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.deepEqual(
    (await localRpc('sync.get', { id: noTabJob.id })).items.map((r) => r.status),
    ['verified', 'verified'],
  )
  assert.deepEqual(ops.slice(beforeWrites), [
    'CreateDraftTweet',
    'FetchDraftTweets',
    'INIT',
    'APPEND',
    'FINALIZE',
    'INIT',
    'APPEND',
    'FINALIZE',
    'ArticleEntityDraftCreate',
    'ArticleEntityUpdateCoverMedia',
    'ArticleEntityResultByRestId',
  ])
  assert.deepEqual(mediaRoutes.slice(-6), Array(6).fill('background'))
  rejectWorkerMedia = true
  const mediaPost = await localRpc('draft.create', {
    input: { kind: 'post', source: '有图稿件传输检查\n\n![示例](flow.png)', assets: full.assets },
  })
  const later = await localRpc('draft.create', {
    input: { kind: 'post', source: '第二条未提交的模拟帖子' },
  })
  async function saveFixture(items) {
    const plan = await localRpc('sync.plan', {
      account: author,
      items: items.map(({ draft }) => ({ id: draft.id, version: draft.version })),
    })
    assert.ok(plan.ready)
    const { id } = await localRpc('sync.run', { account: author, token: plan.token, ackWarnings: true })
    for (let i = 0; i < 100; i++) {
      const result = await localRpc('sync.get', { id })
      if (result.done) return result
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('Image batch timeout')
  }
  const attempt = ops.length
  const stopped = await saveFixture([mediaPost, later])
  assert.equal(stopped.items[0].mediaRoute, 'background')
  assert.match(stopped.items[0].detail, /403.*INIT.*220/)
  assert.doesNotMatch(stopped.items[0].detail, /private fixture/)
  assert.equal(stopped.items[1].status, 'local')
  assert.equal(stopped.remaining, 1)
  assert.deepEqual(ops.slice(attempt), ['INIT'])
  await button('同步记录').click()
  const failedBatch = page.locator('dialog .job').filter({ hasText: '图片上传被拒绝（403）' }).first()
  await failedBatch.getByRole('button', { name: '查看结果' }).click()
  await page.getByText('扩展后台上传 · 未发起建稿', { exact: true }).waitFor()
  await screenshot('media-denied')
  const review = page.locator('dialog').getByRole('button', { name: '重新检查本稿' })
  assert.equal(await review.count(), 0)
  assert.equal(stopped.items[0].canReviewMedia, true)
  await assert.rejects(localRpc('local.planMedia', { id: mediaPost.draft.id, job: stopped.id }), /X 首页/)
  const same = await ctx.newPage()
  await same.goto('https://x.com/home')
  await page.bringToFront()
  const online = await localRpc('ui.connect')
  assert.equal(online.connection.via, 'viewer')
  assert.equal(online.connection.mediaRoute, 'page')
  assert.equal(online.account, author)
  assert.deepEqual(ops.slice(attempt), ['INIT'])
  await review.waitFor()
  await screenshot('media-review-ready')
  await review.click()
  const confirmMedia = page.locator('dialog').getByRole('button', { name: '保存 1 份草稿' })
  await confirmMedia.waitFor()
  assert.equal(await page.locator('dialog .planRow').count(), 1)
  assert.match(await page.locator('dialog').innerText(), /只检查了这份稿件，尚未上传/)
  assert.doesNotMatch(await page.locator('dialog').innerText(), /第二条未提交/)
  assert.deepEqual(ops.slice(attempt), ['INIT'])
  await screenshot('media-review-plan')
  const staleMediaPlan = await localRpc('local.planMedia', { id: mediaPost.draft.id, job: stopped.id })
  await same.close()
  assert.equal((await localRpc('ui.connect')).connection.mediaRoute, 'background')
  await page
    .locator('dialog')
    .getByText(/原账号的 X 页面已断开/)
    .waitFor()
  assert.ok(await confirmMedia.isDisabled())
  await assert.rejects(localRpc('sync.run', { ...staleMediaPlan, ackWarnings: true }), /页面已断开/)
  assert.equal((await localRpc('draft.get', { id: mediaPost.draft.id })).job, stopped.id)
  assert.deepEqual(ops.slice(attempt), ['INIT'])
  await page.locator('dialog').getByRole('button', { name: '返回' }).click()
  const restoredHome = await ctx.newPage()
  await restoredHome.goto('https://x.com/home')
  await page.bringToFront()
  assert.equal((await localRpc('ui.connect')).connection.mediaRoute, 'page')
  await button('同步记录').click()
  await failedBatch.getByRole('button', { name: '查看结果' }).click()
  await review.click()
  await confirmMedia.waitFor()
  assert.deepEqual(ops.slice(attempt), ['INIT'])
  await confirmMedia.click()
  await page.locator('dialog .syncOverview.complete').waitFor()
  assert.equal((await localRpc('draft.get', { id: mediaPost.draft.id })).status, 'verified')
  assert.equal((await localRpc('draft.get', { id: later.draft.id })).status, 'local')
  assert.equal((await localRpc('sync.get', { id: stopped.id })).items[0].canReviewMedia, false)
  assert.deepEqual(ops.slice(attempt), [
    'INIT',
    'INIT',
    'APPEND',
    'FINALIZE',
    'CreateDraftTweet',
    'FetchDraftTweets',
  ])
  await button('完成').click()
  // A fresh, explicit request including multiple pictures and a segmented upload.
  const large = largeImage()
  assert.ok(large.length > 4 * 1024 ** 2 && large.length < 5 * 1024 ** 2)
  const newPost = await localRpc('draft.create', {
    input: {
      kind: 'post',
      source: '同账号页面上传测试\n\n![大图](large.png)\n\n![示例](flow.png)',
      assets: [
        ...full.assets,
        { path: 'large.png', data: 'data:image/png;base64,' + large.toString('base64') },
      ],
    },
  })
  const startMulti = ops.length
  const completed = await saveFixture([newPost])
  assert.equal(completed.items[0].mediaRoute, 'page')
  assert.equal(completed.items[0].status, 'verified')
  assert.deepEqual(mediaRoutes.slice(-10), Array(10).fill('page'))
  assert.deepEqual(segments.slice(-3), ['0', '1', '0'])
  assert.equal(completed.items[0].remote.media.length, 2)
  assert.deepEqual(ops.slice(startMulti), [
    'INIT',
    'APPEND',
    'APPEND',
    'FINALIZE',
    'INIT',
    'APPEND',
    'FINALIZE',
    'CreateDraftTweet',
    'FetchDraftTweets',
  ])
  nativeDrafts = Array.from({ length: 5 }, (_, i) => ({
    rest_id: '213600000000000099' + i,
    tweet_create_request: { status: '无关测试稿' + i, media_ids: [] },
    user_results: { result: { rest_id: accountId } },
  }))
  const blockedImage = await localRpc('draft.create', {
    input: { kind: 'post', source: '测试写入受限', attachments: ['flow.png'], assets: full.assets },
  })
  rejectPost = 344
  const beforeLimit = ops.length
  const deniedWrite = await saveFixture([blockedImage])
  assert.equal(deniedWrite.items[0].status, 'error')
  assert.equal(deniedWrite.items[0].blockedCode, 344)
  assert.deepEqual(ops.slice(beforeLimit), ['INIT', 'APPEND', 'FINALIZE', 'CreateDraftTweet'])
  await button('同步记录').click()
  const limitResult = page.locator('dialog .job').filter({ hasText: 'X 写入受限（344），未建稿' }).first()
  await limitResult.getByRole('button', { name: '查看结果' }).click()
  await page.getByText('X 写入受限（344），未建稿', { exact: true }).waitFor()
  assert.doesNotMatch(
    await page.locator('dialog').innerText(),
    /private limit|协议错误|图片上传被拒绝|待确认/,
  )
  await screenshot('limit-rejected')
  await button('完成').click()
  rejectPost = 'partial344'
  const mixedImage = await localRpc('draft.create', {
    input: { kind: 'post', source: '测试待核对的带图稿件', attachments: ['flow.png'], assets: full.assets },
  })
  const beforeMixed = ops.length
  const uncertain = await saveFixture([mixedImage])
  assert.equal(uncertain.items[0].status, 'uncertain')
  assert.equal(uncertain.items[0].lastCheck.checkedCount, 5)
  assert.equal(uncertain.items[0].listFormat, 'viewer.draft_list.response_data')
  assert.deepEqual(ops.slice(beforeMixed), [
    'INIT',
    'APPEND',
    'FINALIZE',
    'CreateDraftTweet',
    'FetchDraftTweets',
  ])
  await button('同步记录').click()
  const ambiguousResult = page
    .locator('dialog .job')
    .filter({ hasText: 'X 写入受限（344），未找到匹配' })
    .first()
  await ambiguousResult.getByRole('button', { name: '查看结果' }).click()
  await page.getByText('X 写入受限（344），未找到匹配', { exact: true }).waitFor()
  const onlyRead = ops.length
  await button('核对 X 草稿箱').click()
  await page
    .locator('dialog')
    .getByText(/本次核对了 5 条草稿/)
    .last()
    .waitFor()
  await screenshot('limit-missing')
  nativeDrafts.unshift({
    rest_id: pid,
    tweet_create_request: { status: '测试待核对的带图稿件', media_ids: uncertain.items[0].sentMedia },
    media_entities: [{ media_info: {} }],
    user_results: { result: { rest_id: accountId } },
  })
  await button('核对 X 草稿箱').click()
  await page.locator('dialog .syncOverview.complete').waitFor()
  assert.equal((await localRpc('draft.get', { id: mixedImage.draft.id })).remote.id, pid)
  assert.deepEqual(ops.slice(onlyRead), ['FetchDraftTweets', 'FetchDraftTweets'])
  await button('完成').click()
  nativeDrafts = undefined
  rejectPost = false
  console.log(
    'PASS · 344 rejection versus partial receipt, five native draft rows, exact image and text match restores draft ID via read-only checks',
  )
  await restoredHome.close()
  await localRpc('ui.connect')
  console.log(
    'PASS · media 403 stops before creation, isolated single-draft review, missing page blocks save, explicit confirmation, 4+ MiB multi-image upload via matching X tab',
  )
  await localRpc('ui.grant', { enabled: true, account: author })
  viewerAccount = 'new_author'
  viewerId = '200000000000005'
  await ctx.addCookies([
    { name: 'twid', value: 'u%3D' + viewerId, domain: '.x.com', path: '/', secure: true },
  ])
  await page.locator('.xChip.online').filter({ hasText: '@new_author' }).waitFor()
  assert.ok(!(await localRpc('status')).grantUntil)
  await ctx.clearCookies({ name: 'ct0' })
  await page.locator('.xChip.failed').waitFor()
  assert.equal((await localRpc('status')).canSync, false)
  assert.equal((await localRpc('ui.connect')).account, undefined)
  const extra = await ctx.newPage()
  await extra.goto('https://x.com/home')
  await display(nav(author), extra)
  assert.match((await localRpc('ui.connect')).connection.detail, /不一致/)
  viewerCode = 401
  assert.equal((await localRpc('ui.connect')).account, undefined)
  viewerCode = 200
  await display(nav(viewerAccount), extra)
  assert.equal((await localRpc('ui.connect')).account, viewerAccount)
  viewerCode = 404
  await display(nav(author), extra)
  assert.equal((await localRpc('ui.connect')).account, undefined)
  await display(nav(viewerAccount), extra)
  const fallback = await localRpc('ui.connect')
  assert.equal(fallback.connection.via, 'fallback')
  assert.equal(fallback.account, viewerAccount)
  await localRpc('ui.sessionMode', { enabled: false })
  assert.equal((await localRpc('status')).connection.via, 'navigation')
  await extra.close()
  assert.equal((await localRpc('status')).sessionMode, false)
  assert.deepEqual(blocked, [])
  console.log(
    'PASS · explicit browser session verification with no X tab, post + article + media + cover, readback, account switch, logout, conflict, 401 and 404 fallback',
  )
  await localRpc('ui.agent', { enabled: false })
  const countBeforePaste = ops.length
  await checkRicoPaste(ctx, origin, (p, name) =>
    p.screenshot({ path: join(out, name + '.png'), animations: 'disabled' }),
  )
  assert.equal(ops.length, countBeforePaste, 'paste may not upload or create anything')
  assert.deepEqual(blocked, [])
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
