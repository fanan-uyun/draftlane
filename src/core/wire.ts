import type { ContentState, ContentBlock, EntityValue, BlockType } from '@kaitox/x-article'
import { ensure, validId, type Report, type Block, type Kind } from './model.ts'

const textTypes: Partial<Record<Block['type'], BlockType>> = {
  p: 'unstyled',
  h1: 'header-one',
  h2: 'header-two',
  quote: 'blockquote',
  ul: 'unordered-list-item',
  ol: 'ordered-list-item',
  caption: 'unstyled',
}
export type ArticlePayload = { title: string; content_state: ContentState }
export type PostPayload = {
  post_tweet_request: {
    status: string
    auto_populate_reply_metadata: false
    exclude_reply_user_ids: string[]
    media_ids: string[]
  }
}
export type Payload = ArticlePayload | PostPayload
export function buildPayload(r: Report, ids: string[]): Payload {
  ensure(r.ok, '请先修复导入检查中的错误')
  ensure(ids.length === r.media.length && ids.every(validId), '图片 ID 和正文不匹配')
  if (r.kind === 'post')
    return {
      post_tweet_request: {
        status: r.postText,
        auto_populate_reply_metadata: false,
        exclude_reply_user_ids: [],
        media_ids: ids,
      },
    }
  const state: ContentState = { blocks: [], entity_map: [] }
  function entity(value: EntityValue) {
    const key = state.entity_map.length
    state.entity_map.push({ key, value })
    return key
  }
  let picture = 0
  for (const b of r.blocks) {
    const type = textTypes[b.type] ?? 'atomic'
    const block: ContentBlock = {
      key: (state.blocks.length + 1679616).toString(36),
      type,
      text: type === 'atomic' ? ' ' : b.text,
      data: {},
      entity_ranges: [],
      inline_style_ranges: [],
    }
    const atomic = (v: EntityValue) => block.entity_ranges.push({ key: entity(v), offset: 0, length: 1 })
    switch (b.type) {
      case 'hr':
        atomic({ type: 'DIVIDER', mutability: 'Immutable', data: {} })
        break
      case 'tweet':
        ensure(validId(b.tweet), '引用帖的 ID 无效')
        atomic({ type: 'TWEET', mutability: 'Immutable', data: { tweet_id: b.tweet } })
        break
      case 'image': {
        const item = {
          local_media_id: state.entity_map.length,
          media_id: ids[picture++],
          media_category: 'DraftTweetImage' as const,
        }
        atomic({ type: 'MEDIA', mutability: 'Immutable', data: { media_items: [item] } })
        break
      }
      case 'code':
      case 'table': {
        const longest = (b.text.match(/`+/g) ?? []).reduce((length, v) => Math.max(length, v.length), 2)
        const fence = '`'.repeat(longest + 1)
        const md =
          b.type === 'table' ? b.text : fence + (b.lang || 'plaintext') + '\n' + b.text + '\n' + fence
        atomic({ type: 'MARKDOWN', mutability: 'Mutable', data: { markdown: '\n' + md + '\n' } })
        break
      }
      default: {
        let offset = 0,
          priorLink = '',
          key = -1
        for (const run of b.runs ?? []) {
          const length = run.text.length
          if (run.href && length) {
            if (priorLink === run.href) block.entity_ranges.at(-1)!.length += length
            else {
              key = entity({ type: 'LINK', mutability: 'Mutable', data: { url: run.href } })
              block.entity_ranges.push({ key, offset, length })
            }
          }
          priorLink = run.href || ''
          for (const style of new Set(run.styles)) {
            if (length) block.inline_style_ranges.push({ style, offset, length })
          }
          offset += length
        }
        ensure(!b.runs || offset === block.text.length, '行内样式与文字长度不一致')
      }
    }
    state.blocks.push(block)
  }
  ensure(picture === ids.length, '正文图片顺序异常')
  return { title: r.title, content_state: state }
}
export function receiptURL(kind: Kind, id: string) {
  ensure(validId(id), 'X 未返回有效的草稿编号')
  return kind === 'article'
    ? 'https://x.com/compose/articles/edit/' + id
    : 'https://x.com/compose/post/unsent/drafts'
}
function asId(id: unknown) {
  return validId(id)
    ? id
    : typeof id === 'number' && Number.isSafeInteger(id) && id > 0
      ? String(id)
      : undefined
}
export function createdId(kind: Kind, data: any) {
  if (kind === 'article')
    return asId(data?.articleentity_create_draft?.article_entity_results?.result?.rest_id)
  const x =
    data?.tweet_create_draft ??
    data?.create_draft_tweet ??
    data?.draft_tweet_create ??
    data?.drafttweet_create ??
    data?.createDraftTweet
  return (
    asId(x?.draft_tweet_results?.result?.rest_id) ??
    asId(x?.tweet_results?.result?.rest_id) ??
    asId(x?.draft_tweet?.rest_id) ??
    asId(x?.draft_tweet?.id_str) ??
    asId(x?.draft_tweet_id) ??
    asId(x?.draft_id) ??
    asId(x?.tweet_id) ??
    asId(x?.draft_tweet?.tweet_id) ??
    asId(x?.draft_tweet?.id) ??
    asId(x?.rest_id) ??
    asId(x?.id_str) ??
    asId(x?.id) ??
    asId(x)
  )
}
function findById(value: any, id: string, article: boolean, depth = 0): any {
  if (!value || typeof value !== 'object' || depth > 9) return
  if (
    [value.rest_id, value.id_str, value.draft_tweet_id, value.tweet_id, value.draft_id, value.id].some(
      (v) => asId(v) === id,
    )
  ) {
    if (
      article
        ? value.content_state?.blocks
        : Array.isArray(value.media_ids) ||
          typeof (
            value.legacy?.full_text ??
            value.status ??
            value.text ??
            value.full_text ??
            value.post_tweet_request?.status
          ) === 'string'
    )
      return value
  }
  for (const [key, sub] of Object.entries(value)) {
    if (/^(quoted_status|retweeted_status|user_results|quoted_tweet|author)/.test(key)) continue
    const found = findById(sub, id, article, depth + 1)
    if (found) return found
  }
}
const norm = (text: unknown) =>
  typeof text === 'string' ? text.replace(/\r\n?/g, '\n').normalize('NFC') : undefined
function signatures(e: any) {
  const d = e.data ?? {}
  switch (e.type) {
    case 'LINK':
      return [e.type, d.url]
    case 'TWEET':
      return [e.type, d.tweet_id]
    case 'MEDIA':
      return [e.type, d.media_items?.map((m: any) => m.media_id)]
    case 'MARKDOWN':
      return [e.type, norm(d.markdown)]
    case 'DIVIDER':
      return [e.type]
    default:
      return ['unknown']
  }
}
function stateShape(s: any) {
  const entries = new Map((s.entity_map ?? []).map((e: any) => [String(e.key), e.value]))
  return s.blocks.map((b: any) => [
    b.type,
    norm(b.text),
    (b.inline_style_ranges ?? []).map((r: any) => [r.offset, r.length, r.style]).sort(),
    (b.entity_ranges ?? []).map((r: any) => [
      r.offset,
      r.length,
      signatures(entries.get(String(r.key)) ?? {}),
    ]),
  ])
}
export function verifyDraft(data: any, id: string, body: Payload, cover?: string): string {
  const item = findById(data, id, 'content_state' in body)
  if (!item) return '未能按编号回读，草稿可能已保存，请打开 X 核对。'
  if ('content_state' in body) {
    if (norm(item.title) !== norm(body.title)) return '回读标题与本地不同。'
    if (JSON.stringify(stateShape(item.content_state)) !== JSON.stringify(stateShape(body.content_state)))
      return '回读的正文、样式或媒体与本地不完全匹配，请打开 X 核对。'
    if (
      cover &&
      ![
        item.cover_media?.media_id,
        item.cover_media?.media_id_str,
        item.cover_media?.id_str,
        item.cover_media?.media_info?.media_id,
      ].includes(cover)
    )
      return '正文回读通过，封面编号尚未确认。'
  } else {
    const actual = item.post_tweet_request ?? item.legacy ?? item
    const expected = body.post_tweet_request
    if (norm(actual.full_text ?? actual.text ?? actual.status) !== norm(expected.status))
      return '帖子回读文本与本地不一致，可能发生链接改写或截断。'
    const media =
      actual.media_ids ??
      (actual.extended_entities?.media ?? actual.entities?.media ?? actual.media)?.map(
        (m: any) => m.id_str ?? m.media_id ?? m,
      )
    if (JSON.stringify(media ?? []) !== JSON.stringify(expected.media_ids))
      return '帖子回读的附件数量或顺序尚未确认。'
  }
  return ''
}

// Search only draft collections, never arbitrary nested tweets, author IDs or quotes.
// Only the result for the requested post leaves the isolated X tab.
export type Match =
  | { state: 'found'; id?: string; source: 'list' | 'page' }
  | { state: 'missing' | 'multiple' | 'unknown'; detail: string }
export function matchPost(data: any, body: PostPayload): Match {
  const expected = body.post_tweet_request
  const rows: any[] = []
  let recognized = false
  function walk(v: any, inside = false, depth = 0) {
    if (!v || typeof v !== 'object' || depth > 10) return
    if (Array.isArray(v)) {
      if (inside) recognized = true
      for (const item of v) walk(item, inside, depth + 1)
      return
    }
    if (inside) {
      const post =
        v.post_tweet_request ??
        v.tweet_create_request ??
        v.draft_tweet?.post_tweet_request ??
        v.draft_tweet ??
        v.tweet?.legacy ??
        v.tweet ??
        v.legacy ??
        v
      const text = post.full_text ?? post.status ?? post.text ?? post.tweet_text
      if (typeof text === 'string') {
        recognized = true
        if (norm(text) !== norm(expected.status)) return
        if (
          post.in_reply_to_status_id ||
          post.in_reply_to_status_id_str ||
          post.attachment_url ||
          post.poll ||
          post.card_uri
        )
          return
        const media =
          post.media_ids ??
          post.media_id_strings ??
          post.extended_entities?.media ??
          post.entities?.media ??
          post.media ??
          v.media_ids ??
          v.media ??
          []
        if (!Array.isArray(media) || media.length !== expected.media_ids.length) return
        if (
          !media.every(
            (m, i) =>
              asId(m?.media_id_string ?? m?.media_id ?? m?.id_str ?? m?.id ?? m) === expected.media_ids[i],
          )
        )
          return
        const id = asId(
          v.draft_tweet_id ??
            v.draft_id ??
            v.tweet_id ??
            v.rest_id ??
            v.id_str ??
            v.id ??
            post.draft_tweet_id ??
            post.rest_id,
        )
        rows.push({ id })
        return
      }
    }
    for (const [key, val] of Object.entries(v)) {
      if (/^(?:quoted|retweeted|author|user_results|media|scheduled|suggested)/i.test(key)) continue
      const draft =
        /^(?:viewer_)?(?:draft_?tweets?|tweet_?drafts?|drafts|fetch_?draft_?tweets)(?:_results?|_timeline|_list)?$/i.test(
          key,
        )
      if (
        draft ||
        /^(?:viewer|data|result|results|entries|items|timeline|instructions|content|draft|tweet_results|edges|node|list)$/i.test(
          key,
        )
      )
        walk(val, draft || inside, depth + 1)
    }
  }
  walk(data)
  if (rows.length === 1) return { state: 'found', id: rows[0].id, source: 'list' }
  if (rows.length > 1)
    return { state: 'multiple', detail: '草稿箱有多条相同内容，无法确定对应编号。请勿重发。' }
  return recognized
    ? {
        state: 'missing',
        detail: '本次读取的草稿中没有完全匹配的正文和附件。列表可能延迟或不完整，请稍后再查。',
      }
    : { state: 'unknown', detail: '无法识别 X 返回的草稿列表，请打开帖子草稿箱后再次核对。' }
}
