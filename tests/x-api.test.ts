import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { analyze } from '../src/core/analyze.ts'
import { fileItems } from '../src/bridge/local.ts'
import { parseViewer, browserSession, invalidateViewer } from '../src/extension/session.ts'
import { createWebSite } from '../src/extension/x-api.ts'
import {
  buildPayload,
  createdId,
  verifyDraft,
  matchPost,
  type ArticlePayload,
  type PostPayload,
} from '../src/core/wire.ts'
import { Declined } from '../src/core/sync.ts'

const dir = 'examples'
const [article, post] = fileItems([{ path: dir + '/article.md' }, { path: dir + '/post.txt' }])
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const handle = 'test_author',
  aid = '2136000000000000001',
  pid = '2136000000000000002'
test('实际 X 网页适配器 · 两份示例与图片用本地 HTTP 替身验证请求、上传、封面、编号、回读', async () => {
  const ops: string[] = []
  let a: any,
    p: any,
    cover = '',
    index = 0
  const web = createWebSite(
    async (url, init) => {
      const parsed = new URL(url)
      assert.ok(['https://x.com', 'https://upload.x.com'].includes(parsed.origin))
      assert.equal(init.credentials, 'include')
      assert.equal(init.redirect, 'error')
      assert.equal((init.headers as any)['x-csrf-token'], 'fake-local')
      assert.equal('cookie' in init.headers!, false)
      assert.ok(!parsed.pathname.includes('/settings.json'))
      const command = parsed.searchParams.get('command')
      if (command) {
        assert.equal(parsed.hostname, 'upload.x.com')
        assert.equal(init.method, 'POST')
        ops.push(command)
        if (command === 'INIT') return json({ media_id_string: String(++index) })
        assert.equal(parsed.searchParams.get('media_id'), String(index))
        if (command === 'APPEND') {
          assert.equal(init.body instanceof FormData, true)
          assert.ok((init.body as FormData).get('media') instanceof Blob)
          return new Response(null, { status: 204 })
        }
        assert.equal(command, 'FINALIZE')
        return json({ media_id_string: String(index) })
      }
      const operation = parsed.pathname.split('/').at(-1)!
      ops.push(operation)
      if (init.method === 'GET') {
        const variables = JSON.parse(parsed.searchParams.get('variables')!)
        if (operation === 'FetchDraftTweets') {
          assert.deepEqual(variables, { ascending: false })
          return json({ data: { viewer: { draft_tweets: [{ rest_id: pid, post_tweet_request: p }] } } })
        }
        assert.equal(operation, 'ArticleEntityResultByRestId')
        assert.equal(variables.articleEntityId, aid)
        return json({
          data: { article_results: { result: { ...a, rest_id: aid, cover_media: { media_id: cover } } } },
        })
      }
      const body = JSON.parse(init.body as string)
      assert.equal(body.queryId, parsed.pathname.split('/').at(-2))
      const variables = body.variables
      if (operation === 'ArticleEntityDraftCreate') {
        a = variables
        assert.equal(a.content_state.blocks.length, 74)
        return json({
          data: { articleentity_create_draft: { article_entity_results: { result: { rest_id: aid } } } },
        })
      }
      if (operation === 'ArticleEntityUpdateCoverMedia') {
        assert.equal(variables.articleEntityId, aid)
        assert.equal(body.fieldToggles, undefined)
        cover = variables.coverMedia.media_id
        return json({ data: { articleentity_update_cover_media: { rest_id: aid } } })
      }
      assert.equal(operation, 'CreateDraftTweet')
      p = variables.post_tweet_request
      assert.equal(p.status, post.source)
      assert.equal(variables.execute_at, undefined)
      return json({ data: { create_draft_tweet: { draft_tweet_id: pid } } })
    },
    async () => 'fake-local',
    () => 'Test_Author',
  )
  const r = analyze(article)
  const ids = []
  for (const path of [...r.media, r.cover!])
    ids.push(
      await web.upload(
        handle,
        article.assets!.find((a) => a.path === path)!,
      ),
    )
  const body = buildPayload(r, ids.slice(0, 2))
  const articleId = await web.create(handle, body)
  assert.equal(articleId, aid)
  await web.cover(handle, articleId, ids[2])
  assert.equal(await web.verify(handle, aid, body, ids[2]), '')
  const postBody = buildPayload(analyze(post), [])
  const postId = await web.create(handle, postBody)
  assert.equal(postId, pid)
  assert.equal(await web.verify(handle, pid, postBody), '')
  assert.deepEqual(ops, [
    ...Array(3).fill(['INIT', 'APPEND', 'FINALIZE']).flat(),
    'ArticleEntityDraftCreate',
    'ArticleEntityUpdateCoverMedia',
    'ArticleEntityResultByRestId',
    'CreateDraftTweet',
    'FetchDraftTweets',
  ])
})
test('拒绝非本人、缺少授权、限流和服务异常，不自动重试，不泄露响应内容', async () => {
  const input = buildPayload(analyze(post), [])
  await assert.rejects(
    createWebSite(
      async () => {
        throw Error('不可访问')
      },
      async () => undefined,
      () => handle,
    ).create(handle, input),
    Declined,
  )
  await assert.rejects(
    createWebSite(
      async () => {
        throw Error('不能发出请求')
      },
      async () => 'ct-test',
      () => 'wrong',
    ).create(handle, input),
    /切换/,
  )
  for (const status of [401, 403, 404, 429, 500, 502]) {
    let count = 0
    const web = createWebSite(
      async (_url, init) => {
        assert.equal(init.method, 'POST')
        count++
        return json({ fake_secret: 'must not be shown' }, status)
      },
      async () => 'local-token',
      () => handle,
    )
    await assert.rejects(
      web.create(handle, input),
      (e: Error) => !e.message.includes('must not') && e instanceof Declined === status < 500,
    )
    assert.equal(count, 1)
  }
})
test('建稿 226 兼容 HTTP 200、403、空对象和空字段，不误清带部分结果的回执', async () => {
  const payload = buildPayload(analyze(post), [])
  for (const [status, data, declined] of [
    [200, undefined, true],
    [200, {}, true],
    [403, null, true],
    [200, { tweet_create_draft: null }, true],
    [200, { tweet_create_draft: { draft_id: pid } }, false],
  ] as const) {
    const web = createWebSite(
      async () =>
        json(
          { data, errors: [{ code: 100 }, { extensions: { code: '226' }, message: 'private detail' }] },
          status,
        ),
      async () => 'test',
      () => handle,
    )
    await assert.rejects(
      web.create(handle, payload),
      (err: Error) =>
        /226/.test(err.message) &&
        !err.message.includes('private detail') &&
        (declined ? err instanceof Declined && err.code === 226 : !(err instanceof Declined)),
    )
  }
})
test('编号、文本、嵌入项、格式、图片顺序或封面不一致，不能误报验证通过', () => {
  assert.equal(createdId('article', { rest_id: aid }), undefined)
  assert.equal(createdId('post', { create_draft_tweet: { draft_tweet_id: Number(pid) } }), undefined)
  const p = buildPayload(analyze(post), []) as PostPayload
  assert.ok(verifyDraft({ rest_id: pid, full_text: '少了一半' }, pid, p))
  const body = buildPayload(analyze(article), ['321', '322']) as ArticlePayload
  const actual = { ...structuredClone(body), rest_id: aid }
  assert.ok(verifyDraft(actual, aid, body, '999'))
  assert.ok(verifyDraft(actual, pid, body))
  assert.equal(verifyDraft(actual, aid, body), '')
  actual.content_state.blocks.find((b) => b.inline_style_ranges.length)!.inline_style_ranges = []
  assert.ok(verifyDraft(actual, aid, body))
})
test('生产扩展包限制站点和权限，不能发布、删除远端草稿或任意转发', () => {
  const base = 'build/extension/'
  const manifest = JSON.parse(readFileSync(base + 'manifest.json', 'utf8'))
  assert.equal(manifest.host_permissions, undefined)
  assert.deepEqual(manifest.optional_host_permissions, [
    'https://x.com/*',
    'https://upload.x.com/*',
    'https://md.ricoui.com/*',
  ])
  assert.deepEqual(manifest.permissions, ['storage', 'scripting', 'sidePanel', 'nativeMessaging'])
  assert.equal(manifest.permissions.includes('cookies'), false)
  assert.deepEqual(manifest.optional_permissions, ['cookies'])
  assert.equal(manifest.externally_connectable, undefined)
  assert.equal(manifest.content_scripts, undefined)
  for (const name of ['site', 'app', 'background']) {
    const code = readFileSync(base + name + '.js', 'utf8')
    if (name === 'background') {
      assert.match(code, /chrome\.cookies\.get\(/)
      assert.doesNotMatch(code, /chrome\.cookies\.(getAll|remove|set)\(/)
    } else assert.doesNotMatch(code, /chrome\.cookies/)
    assert.doesNotMatch(
      code,
      /account\/settings\.json|CreateTweet|CreateScheduledTweet|ArticleEntityPublish|DeleteDraftTweet|auth_token|document\.cookie|chrome\.debugger|x-client-transaction-id/,
    )
  }
})

test('登录检测离线完成，旧账号接口 404 不影响检查，建稿 404 单独标注且不重试', async () => {
  const urls: string[] = []
  const web = createWebSite(
    async (url) => {
      urls.push(url)
      return json({}, 404)
    },
    async () => 'local-only',
    () => handle,
  )
  assert.equal(await web.account(), handle)
  assert.equal(urls.length, 0)
  await assert.rejects(web.create(handle, buildPayload(analyze(post), [])), /帖子建稿接口返回 404/)
  assert.equal(urls.length, 1)
  assert.ok(urls[0].endsWith('/CreateDraftTweet'))
})
test('读取帖子草稿时必须完整匹配，不能误认引用、相似正文、附件和多条同文', async () => {
  const { matchPost } = await import('../src/core/wire.ts')
  const body = buildPayload(analyze({ kind: 'post', source: '春天来了' }), []) as PostPayload
  const item = { tweet_id: pid, post_tweet_request: { status: '春天来了', media_ids: [] } }
  const match = (...entries: any[]) => matchPost({ viewer: { draft_tweets: { entries } } }, body)
  assert.deepEqual(match(item), { state: 'found', id: pid, source: 'list' })
  assert.equal(match(item, item).state, 'multiple')
  assert.equal(match({ tweet_id: pid, text: '春天来…' }).state, 'missing')
  assert.equal(match({ quoted_status: item }).state, 'missing')
  assert.equal(match({ text: '春天来了', media_ids: ['23'] }).state, 'missing')
  assert.equal(matchPost({ user_results: { draft_tweets: [item] } }, body).state, 'unknown')
  assert.equal(createdId('post', { tweet_create_draft: { tweet_id: pid } }), pid)
})
test('从建稿和草稿箱的嵌套结果取编号，不选取外层列表项、作者或冲突编号', async () => {
  const { matchPost } = await import('../src/core/wire.ts')
  const body = buildPayload(analyze({ kind: 'post', source: '嵌套回执' }), []) as PostPayload
  const draft = { draft_tweet_id_str: pid, post_tweet_request: body.post_tweet_request }
  const result = { draft_tweet: draft }
  const row = { id: '99', draft_tweet_results: { result } }
  assert.equal(createdId('post', { create_draft_tweet: row }), pid)
  assert.equal(createdId('post', { tweet_create_draft: { draft_tweet_result: { result } } }), pid)
  assert.equal(createdId('post', { tweet_create_draft: { author: { id: pid }, success: true } }), undefined)
  assert.equal(createdId('post', { tweet_create_draft: { ...row, draft_id: '123' } }), undefined)
  for (const entry of [row, result]) {
    assert.deepEqual(matchPost({ draft_tweets: [entry] }, body), {
      state: 'found',
      id: pid,
      source: 'list',
    })
    assert.equal(matchPost({ draft_tweets: [entry, entry] }, body).state, 'multiple')
  }
})
test('建稿回执直接返回 19 位整数时不丢精度', async () => {
  const web = createWebSite(
    async () => new Response('{"data":{"tweet_create_draft":' + pid + '}}'),
    async () => 'fake-local',
    () => handle,
  )
  assert.equal(await web.create(handle, buildPayload(analyze(post), [])), pid)
})

test('会话核验仅认 Viewer 本人的精确账号与字符串编号，不信任其他用户或不完整响应', () => {
  const record = { rest_id: pid, core: { screen_name: 'TEST_AUTHOR' }, legacy: { screen_name: handle } }
  const reply = (value: object) => ({ data: { viewer: { user_results: { result: value } } } })
  assert.deepEqual(parseViewer(reply(record)), { id: pid, handle })
  assert.deepEqual(parseViewer(reply({ rest_id: pid, legacy: record.legacy })), { id: pid, handle })
  for (const invalid of [
    { data: { user: { result: record } } },
    reply({ ...record, rest_id: Number(pid) }),
    reply({ ...record, legacy: { screen_name: 'other' } }),
    reply({ ...record, __typename: 'UserUnavailable' }),
    reply({ rest_id: pid }),
    { ...reply(record), errors: [{ message: 'private' }] },
  ])
    assert.throws(() => parseViewer(invalid), Declined)
})
test('会话核验无权限不读 Cookie，切号或凭据失效取消旧请求，限流后不立即重试', async (t) => {
  let enabled = false,
    allowed = false,
    reads = 0,
    calls = 0
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      permissions: { contains: async () => allowed },
      storage: { local: { get: async () => ({ sessionMode: enabled }) } },
      cookies: {
        get: async ({ name, url }: { name: string; url: string }) => {
          assert.equal(url, 'https://x.com/')
          assert.ok(name === 'ct0' || name === 'twid')
          reads++
          return { value: name === 'twid' ? 'u%3D' + pid : 'synthetic' }
        },
      },
    },
  })
  t.after(() => {
    invalidateViewer()
    if (original) Object.defineProperty(globalThis, 'chrome', original)
    else Reflect.deleteProperty(globalThis, 'chrome')
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const u = new URL(url)
    assert.equal(u.origin, 'https://x.com')
    assert.equal(u.pathname.split('/').at(-1), 'Viewer')
    assert.equal(init.method, 'GET')
    assert.equal(init.credentials, 'include')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).has('cookie'), false)
    calls++
    if (calls === 1)
      return json({
        data: { viewer: { user_results: { result: { rest_id: pid, core: { screen_name: handle } } } } },
      })
    if (calls === 2) {
      invalidateViewer()
      return json({
        data: { viewer: { user_results: { result: { rest_id: pid, core: { screen_name: handle } } } } },
      })
    }
    return json({}, 429)
  })
  await assert.rejects(browserSession(true))
  enabled = true
  await assert.rejects(browserSession(true))
  assert.equal(reads, 0)
  allowed = true
  const [a, b] = await Promise.all([browserSession(true), browserSession(true)])
  assert.equal(a.handle, b.handle)
  assert.equal(calls, 1)
  invalidateViewer()
  await assert.rejects(a.site.create(handle, buildPayload(analyze(post), [])), /变化/)
  assert.equal(calls, 1)
  await assert.rejects(browserSession(true), /变化/)
  await assert.rejects(browserSession(true), /受限/)
  await assert.rejects(browserSession(true), /受限/)
  assert.equal(calls, 3)
})

test('图片上传 403 使用对应阶段、数值错误码，不暴露响应且不重发', async () => {
  const asset = article.assets![0]
  for (const stage of ['INIT', 'APPEND', 'FINALIZE']) {
    const calls: string[] = []
    const client = createWebSite(
      async (url) => {
        const command = new URL(url).searchParams.get('command')!
        calls.push(command)
        if (command === stage)
          return stage === 'APPEND'
            ? new Response('<html>secret</html>', { status: 403 })
            : json({ errors: [{ code: 220, message: 'secret' }] }, 403)
        return command === 'INIT'
          ? json({ media_id_string: '554433' })
          : new Response(null, { status: 204 })
      },
      async () => 'test',
      () => handle,
    )
    await assert.rejects(client.upload(handle, asset), (e: Error) => {
      assert.match(e.message, new RegExp('403.*' + stage))
      if (stage !== 'APPEND') assert.match(e.message, /220/)
      assert.doesNotMatch(e.message, /secret|554433/)
      return e instanceof Declined
    })
    assert.deepEqual(
      calls,
      ['INIT', 'APPEND', 'FINALIZE'].slice(0, 1 + ['INIT', 'APPEND', 'FINALIZE'].indexOf(stage)),
    )
  }
})

test('网页在上传过程中切换账号，后续分片或完成请求不会发出', async () => {
  for (const switchAt of ['INIT', 'APPEND']) {
    let name = handle
    const commands: string[] = []
    const client = createWebSite(
      async (url) => {
        const command = new URL(url).searchParams.get('command')!
        commands.push(command)
        if (command === switchAt) name = 'another'
        return json({ media_id_string: '1345' })
      },
      async () => 'synthetic',
      () => name,
    )
    await assert.rejects(client.upload(handle, article.assets![0]), /已切换/)
    assert.deepEqual(commands, switchAt === 'INIT' ? ['INIT'] : ['INIT', 'APPEND'])
  }
})

test('建稿 344 明确拒绝与部分结果分开处理，不记录服务器原话、不重试', async () => {
  const body = buildPayload(analyze(post), [])
  for (const [status, data, rejected] of [
    [200, undefined, true],
    [200, {}, true],
    [400, { tweet_create_draft: null }, true],
    [403, null, true],
    [429, null, true],
    [200, { tweet_create_draft: { success: true } }, false],
    [200, { tweet_create_draft: { draft_tweet_id: pid } }, false],
  ] as const) {
    let calls = 0
    const site = createWebSite(
      async () => {
        calls++
        return json(
          { errors: [{ code: 1 }, { extensions: { code: '344' }, message: 'private data' }], data },
          status,
        )
      },
      async () => 'test',
      () => handle,
    )
    await assert.rejects(
      site.create(handle, body),
      (e: Error) =>
        /344/.test(e.message) &&
        !e.message.includes('private data') &&
        (rejected
          ? e instanceof Declined && e.code === 344
          : !(e instanceof Declined) && /部分结果/.test(e.message)),
    )
    assert.equal(calls, 1)
  }
})

test('未匹配回执只包含数量和预设诊断，不能带出草稿正文、任意键或账号编号', async () => {
  const data = {
    viewer: {
      rest_id: aid,
      unknownPrivateKey: 'secret',
      draft_tweets_slice: {
        items: [{ rest_id: pid, post_tweet_request: { status: 'protected', media_ids: ['91820'] } }],
      },
    },
  }
  const site = createWebSite(
    async () => json({ data }),
    async () => 'test',
    () => handle,
  )
  const body = buildPayload(analyze(post), []) as PostPayload
  const result = await site.lookup!(handle, body)
  assert.equal(result.state, 'missing')
  assert.equal(result.checkedCount, 1)
  assert.match(result.detail, /核对了 1 条/)
  assert.doesNotMatch(JSON.stringify(result), /protected|secret|unknownPrivateKey|91820/)
})

test('仅识别本人列表下的建稿请求，核对媒体顺序、正文和草稿编号，忽略作者编号与非草稿', async () => {
  const body = buildPayload(analyze({ kind: 'post', source: '唯一原文' }), []) as PostPayload
  body.post_tweet_request.media_ids = ['2136000000000000899', '2136000000000000900']
  const item = {
    rest_id: pid,
    user_results: { result: { rest_id: aid } },
    media_entities: [{ media_info: {} }, { media_info: {} }],
    tweet_create_request: body.post_tweet_request,
  }
  const inbox = (...items: unknown[]) => ({ viewer: { draft_list: { response_data: items } } })
  const lookup = (data: unknown) => matchPost(data, body)
  assert.deepEqual(lookup(inbox(item)), { state: 'found', id: pid, source: 'list' })
  assert.equal(lookup(inbox(item, item)).state, 'multiple')
  assert.equal(lookup(inbox()).state, 'missing')
  assert.equal(lookup(inbox({ ...item, media_entities: [] })).state, 'missing')
  assert.equal(
    lookup(
      inbox({
        ...item,
        tweet_create_request: {
          ...item.tweet_create_request,
          media_ids: [...body.post_tweet_request.media_ids].reverse(),
        },
      }),
    ).state,
    'missing',
  )
  assert.equal(
    lookup(inbox({ ...item, tweet_create_request: { ...item.tweet_create_request, status: '唯一' } }))
      .state,
    'missing',
  )
  for (const data of [
    { user_results: inbox(item) },
    { viewer: { scheduled_drafts: { records: [item] } } },
    { viewer: { drafts_for_viewer: { response_data: [item] } } },
    { viewer: { draft_list: { scheduled_data: [item] } } },
    { viewer: { draft_list: { quoted_data: [item] } } },
    inbox({ ...item, draft_tweet_id: aid }),
    inbox({ ...item, execute_at: 1 }),
    inbox({ ...item, rest_id: undefined }),
    inbox(item, { id: '123', text: 'other' }),
  ])
    assert.equal(lookup(data).state, 'unknown')
  const payload = JSON.stringify({ data: inbox(item) }).replace(/"(21360000000000009\d\d)"/g, '$1')
  const api = createWebSite(
    async () => new Response(payload),
    async () => 'test',
    () => handle,
  )
  assert.equal(await api.verify(handle, pid, body), '')
  assert.notEqual(await api.verify(handle, aid, body), '')
})
