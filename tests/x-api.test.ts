import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { analyze } from '../src/core/analyze.ts'
import { fileItems } from '../src/bridge/local.ts'
import { createWebSite } from '../src/extension/x-api.ts'
import {
  buildPayload,
  createdId,
  verifyDraft,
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
  assert.deepEqual(manifest.optional_host_permissions, ['https://x.com/*', 'https://upload.x.com/*'])
  assert.equal(manifest.permissions.includes('cookies'), false)
  assert.equal(manifest.externally_connectable, undefined)
  assert.equal(manifest.content_scripts, undefined)
  for (const name of ['site', 'app', 'background']) {
    const code = readFileSync(base + name + '.js', 'utf8')
    assert.doesNotMatch(
      code,
      /account\/settings\.json|CreateTweet|CreateScheduledTweet|ArticleEntityPublish|DeleteDraftTweet|auth_token|chrome\.cookies|document\.cookie|chrome\.debugger|x-client-transaction-id/,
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
