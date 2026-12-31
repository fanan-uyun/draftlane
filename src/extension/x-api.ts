import {
  DEFAULT_BEARER_TOKEN,
  DEFAULT_ARTICLE_FEATURES,
  DEFAULT_COVER_MEDIA_FEATURES,
  DEFAULT_ARTICLE_FIELD_TOGGLES,
  ARTICLE_DRAFT_CREATE_QUERY_ID,
  ARTICLE_UPDATE_COVER_MEDIA_QUERY_ID,
} from '@kaitox/x-article'
import { bytesOf, ensure, validId, type Asset } from '../core/model.ts'
import { type Site, accountName, Declined, AcceptedWithoutId } from '../core/sync.ts'
import { type Payload, createdId, verifyDraft, matchPost } from '../core/wire.ts'

// Fixed allowlist. Never use an operation name, URL, query ID, headers or auth from IPC.
const operations = {
  ArticleEntityDraftCreate: ARTICLE_DRAFT_CREATE_QUERY_ID,
  ArticleEntityUpdateCoverMedia: ARTICLE_UPDATE_COVER_MEDIA_QUERY_ID,
  ArticleEntityResultByRestId: 'eUiP53I_YemhBOI2TMCI3A',
  CreateDraftTweet: 'cH9HZWz_EW9gnswvA4ZRiQ',
  FetchDraftTweets: 'L9RqKWmAWxK6vGtR3Qdsxw',
} as const
type Operation = keyof typeof operations
type Http = (url: string, init: RequestInit) => Promise<Response>
type Guard = () => Promise<string | undefined>
const origin = 'https://x.com'
const upload = 'https://upload.x.com/i/media/upload.json'
function failure(status: number, operation: string): never {
  if ([401, 403].includes(status))
    throw new Declined('X 拒绝访问 (' + status + ')。请确认登录和账号权限，或在 X 完成验证。')
  if (status === 404)
    throw new Declined('X 的' + operation + '接口返回 404。此步骤未获确认，请查看同步记录。')
  if (status === 429) throw new Declined('X 暂时限流 (429)，请稍后再检查。')
  if (status === 400 || status === 413 || status === 422)
    throw new Declined('X 拒绝了请求或媒体格式 (' + status + ')。')
  throw new Error('X 返回异常状态 ' + status + '，未自动重试。')
}
export function createWebSite(http: Http, guard: Guard, identify: () => string): Site {
  async function send(url: string, method: 'POST' | 'GET', body?: BodyInit, mediaAccount?: string) {
    const csrf = await guard()
    if (!csrf) throw new Declined('未检测到 X 网页会话，请在当前浏览器登录 x.com 后重试。')
    // The tab can change accounts between chunks. Verify immediately before dispatch.
    if (mediaAccount && accountName(identify()) !== accountName(mediaAccount))
      throw new Declined('当前 X 账号已切换，已停止上传。未发起建稿。')
    const headers: Record<string, string> = {
      authorization: 'Bearer ' + DEFAULT_BEARER_TOKEN,
      'x-csrf-token': csrf,
      'x-twitter-active-user': 'yes',
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-client-language': 'en',
    }
    if (typeof body === 'string') headers['content-type'] = 'application/json'
    let response: Response
    try {
      response = await http(url, {
        method,
        headers,
        body,
        cache: 'no-store',
        redirect: 'error',
        credentials: 'include',
        signal: AbortSignal.timeout(25000),
      })
    } catch {
      throw new Error('X 连接超时、发生跳转或网络中断。')
    }
    function httpError(errorCode?: unknown): never {
      if (response.status === 403 && url.startsWith(upload + '?')) {
        const command = new URL(url).searchParams.get('command')
        const phase =
          command === 'INIT'
            ? '初始化（INIT）'
            : command === 'APPEND'
              ? '传输分片（APPEND）'
              : '完成上传（FINALIZE）'
        const code =
          typeof errorCode === 'number' &&
          Number.isSafeInteger(errorCode) &&
          errorCode > 0 &&
          errorCode < 10000
            ? '，X 错误码 ' + errorCode
            : ''
        throw new Declined('X 拒绝图片上传（403）· ' + phase + code + '。未发起建稿。')
      }
      const path = new URL(url).pathname
      const op = path.split('/').at(-1)!
      const action: Record<string, string> = {
        ArticleEntityDraftCreate: '文章建稿',
        ArticleEntityUpdateCoverMedia: '封面设置',
        ArticleEntityResultByRestId: '文章回读',
        CreateDraftTweet: '帖子建稿',
        FetchDraftTweets: '帖子回读',
      }
      return failure(response.status, action[op] ?? '媒体上传')
    }
    if (!response.ok && ![400, 403, 429].includes(response.status)) httpError()
    let data
    try {
      const s = await response.text()
      // Preserve integer IDs from JSON source without rounding them through a JS Number.
      data = s
        ? JSON.parse(s, (key: string, value: unknown, context?: { source?: string }) => {
            if (
              typeof value === 'number' &&
              (/(?:^|_)id(?:_str)?$/.test(key) ||
                (/^\d+$/.test(key) && !Number.isSafeInteger(value)) ||
                /^(tweet_create_draft|create_draft_tweet|draft_tweet_create|drafttweet_create|createDraftTweet)$/.test(
                  key,
                )) &&
              validId(context?.source)
            )
              return context!.source
            return value
          })
        : {}
    } catch {
      if (!response.ok) httpError()
      throw new Error('无法解析 X 响应。')
    }
    // X may return a policy rejection inside HTTP 200 with data: {} or a null
    // mutation field. Any non-null result must retain the unknown-write guard.
    if (response.status === 403 && url.startsWith(upload + '?'))
      httpError(data?.errors?.[0]?.code ?? data?.errors?.[0]?.extensions?.code)
    const codes: unknown[] = Array.isArray(data?.errors)
      ? data.errors.flatMap((error: any) => [error?.code, error?.extensions?.code])
      : []
    const restriction = ([226, 344] as const).find(
      (code) => codes.includes(code) || codes.includes(String(code)),
    )
    if (restriction) {
      const empty =
        data.data == null ||
        (typeof data.data === 'object' &&
          !Array.isArray(data.data) &&
          Object.values(data.data).every((v) => v == null))
      if (!empty) throw new Error('X 返回错误 ' + restriction + ' 和部分结果，需核对草稿箱。')
      if (restriction === 344)
        throw new Declined(
          'X 暂时限制了本次请求（344）。请查看 X 的限制提示，稍后再操作，勿连续重试。',
          restriction,
        )
      throw new Declined(
        'X 拒绝了本次请求（226），可能被判定为自动化操作。请先在 X 检查账号提示，勿连续重试。',
        226,
      )
    }
    if (!response.ok) httpError(data?.errors?.[0]?.code ?? data?.errors?.[0]?.extensions?.code)
    if (data?.errors?.length) {
      const code = Number(data.errors[0]?.code)
      if (!data.data && [32, 89, 99, 135, 215, 220, 326, 353, 239, 88].includes(code))
        throw new Declined('X 拒绝操作，错误代码 ' + code + '。请在 X 检查账号或访问权限。')
      throw new Error(
        'X 返回协议错误' + (Number.isFinite(code) ? ' ' + code : '') + '。请检查网页接口兼容性。',
      )
    }
    return data
  }
  async function gql(op: Operation, variables: object) {
    const queryId = operations[op]
    const url = origin + '/i/api/graphql/' + queryId + '/' + op
    const article = op.startsWith('Article'),
      cover = op === 'ArticleEntityUpdateCoverMedia'
    const args: Record<string, unknown> = { variables }
    if (article) {
      args.features = cover ? DEFAULT_COVER_MEDIA_FEATURES : DEFAULT_ARTICLE_FEATURES
      if (!cover) args.fieldToggles = DEFAULT_ARTICLE_FIELD_TOGGLES
    }
    if (op === 'FetchDraftTweets' || op === 'ArticleEntityResultByRestId') {
      const params = new URLSearchParams()
      for (const [k, v] of Object.entries(args)) params.set(k, JSON.stringify(v))
      const result = await send(url + '?' + params.toString(), 'GET')
      return result.data
    }
    return (await send(url, 'POST', JSON.stringify({ ...args, queryId }))).data
  }
  async function account() {
    const handle = accountName(identify())
    if (!(await guard()))
      throw new Declined('网页账号可见，但缺少 X 的请求防伪信息。请刷新 X 首页，确认已登录后再试。')
    return handle
  }
  async function check(handle: string) {
    let current: string
    try {
      current = await account()
    } catch (e) {
      throw new Declined(e instanceof Error ? e.message : '无法核对账号')
    }
    if (current !== accountName(handle)) throw new Declined('当前 X 账号已切换，已停止写入。')
  }
  return {
    account,
    async upload(handle: string, asset: Asset) {
      await check(handle)
      const { bytes, mime } = bytesOf(asset)
      const init = await send(
        upload +
          '?' +
          new URLSearchParams({
            command: 'INIT',
            total_bytes: String(bytes.length),
            media_type: mime,
            media_category: 'tweet_image',
          }),
        'POST',
        undefined,
        handle,
      )
      const id = init.media_id_string
      ensure(validId(id), '上传初始化失败，未获得媒体编号。')
      const chunk = 4 * 1024 * 1024
      for (let n = 0; n * chunk < bytes.length; n++) {
        const form = new FormData()
        form.append('media', new Blob([bytes.slice(n * chunk, (n + 1) * chunk)], { type: mime }), 'image')
        await send(upload + '?command=APPEND&media_id=' + id + '&segment_index=' + n, 'POST', form, handle)
      }
      const result = await send(upload + '?command=FINALIZE&media_id=' + id, 'POST', undefined, handle)
      ensure(
        result.media_id_string === id &&
          (!result.processing_info || result.processing_info.state === 'succeeded'),
        'X 尚未确认图片上传成功，请稍后检查。',
      )
      return id
    },
    async create(handle: string, body: Payload) {
      await check(handle)
      const article = 'content_state' in body
      const data = await gql(article ? 'ArticleEntityDraftCreate' : 'CreateDraftTweet', body)
      const id = createdId(article ? 'article' : 'post', data)
      if (!article && !id && (data?.tweet_create_draft ?? data?.create_draft_tweet)?.success === true)
        throw new AcceptedWithoutId('X 已受理帖子请求，但未返回编号。')
      ensure(id, 'X 未返回可识别的草稿编号。')
      return id
    },
    async cover(handle: string, id: string, media: string) {
      ensure(validId(id) && validId(media), '封面或草稿编号无效')
      await check(handle)
      const data = await gql('ArticleEntityUpdateCoverMedia', {
        articleEntityId: id,
        coverMedia: { media_id: media, media_category: 'DraftTweetImage' },
      })
      ensure(data && Object.keys(data).some((k) => !!data[k]), '未确认 X 封面已设置。')
    },
    async lookup(handle, body) {
      await check(handle)
      const data = await gql('FetchDraftTweets', { ascending: false })
      await check(handle)
      const match = matchPost(data, body)
      if (match.state === 'unknown' && data && typeof data === 'object') match.listRead = true
      return match
    },
    async verify(handle: string, id: string, body: Payload, cover?: string) {
      ensure(validId(id), '草稿编号无效')
      await check(handle)
      const data =
        'content_state' in body
          ? await gql('ArticleEntityResultByRestId', { articleEntityId: id })
          : await gql('FetchDraftTweets', { ascending: false })
      const why = verifyDraft(data, id, body, cover)
      if (why && 'post_tweet_request' in body) {
        const match = matchPost(data, body)
        if (match.state === 'found' && match.id === id) return ''
      }
      return why
    },
  }
}
