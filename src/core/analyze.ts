import { marked, type Token, type Tokens } from 'marked'
import twitter from 'twitter-text'
import { checkLayout, layoutHints } from './layout.ts'
import {
  describe,
  editorImage,
  inspectImage,
  localPath,
  normalize,
  ricoId,
  safePath,
  tweetId,
  webLink,
} from './model.ts'
import type { Input, Block, Issue, Report, Run, Style } from './model.ts'

export function frontmatter(source: string) {
  const head = /^---[ \t]*\n([\s\S]{0,8192}?)\n---[ \t]*(?:\n|$)/.exec(source)
  const meta: Record<string, string> = Object.create(null)
  if (head && /^(?:title|cover|kind|type|format|tags|date|author|description|draft)\s*:/im.test(head[1])) {
    for (const line of head[1].split('\n')) {
      const kv = /^(title|cover|type|kind|format):[ \t]*(.+?)\s*$/i.exec(line)
      if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^(['"])(.*)\1$/, '$2')
    }
    return { source: source.slice(head[0].length), meta, skip: head[0].split('\n').length - 1 }
  }
  return { source, meta, skip: 0 }
}
function preserveFootnotes(source: string) {
  if (!source.includes('[^')) return source
  let fence = ''
  return source
    .split('\n')
    .map((line) => {
      const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
      if (mark) {
        if (!fence) fence = mark
        else if (mark.startsWith(fence)) fence = ''
        return line
      }
      if (fence) return line
      return line.replace(/^([ \t]{0,3})(\[\^[^\]\n]+\]:)/, (_m, a, b) => a + '\\' + b)
    })
    .join('\n')
}
const obsidian = /!\[\[([^\]\n|]+)(?:\|[^\]\n]*)?\]\]/g
const literal = (text: string) =>
  text.replace(
    /&(amp|lt|gt|quot|apos|#39|#x27|nbsp);/g,
    (_, key: string) =>
      (
        ({
          amp: '&',
          lt: '<',
          gt: '>',
          quot: '"',
          apos: "'",
          '#39': "'",
          '#x27': "'",
          nbsp: '\u00a0',
        }) as Record<string, string>
      )[key] ?? _,
  )
// Keep individual parts available for mapping the flattened post back to its source lines.
export function postParts(blocks: Block[]) {
  return blocks.map((b, i) => {
    const text =
      b.runs?.map((r) => (r.href && r.text !== r.href ? r.text + ' (' + r.href + ')' : r.text)).join('') ??
      b.text
    const row =
      b.type === 'image'
        ? ''
        : b.type === 'hr'
          ? '——'
          : b.type === 'ul'
            ? '• ' + text
            : b.type === 'ol'
              ? String(b.index) + '. ' + text
              : b.type === 'quote'
                ? text.replace(/^/gm, '│ ')
                : b.type === 'table'
                  ? (b.cells?.map((row) => row.join(' · ')).join('\n') ?? text)
                  : text
    if (!row) return ''
    const adjacent = (b.type === 'ul' || b.type === 'ol') && blocks[i - 1]?.type === b.type
    return (i > 0 ? (adjacent ? '\n' : '\n\n') : '') + row
  })
}
export function analyze(raw: Input, longPosts = false): Report {
  const d = normalize(raw),
    article = d.kind === 'article',
    isText = d.format === 'text'
  const { source, meta, skip } = isText
    ? { source: d.source, meta: {} as Record<string, string>, skip: 0 }
    : frontmatter(d.source)
  const issues: Issue[] = [],
    blocks: Block[] = [],
    stats: Record<string, number> = {}
  const seen = new Set<string>()
  function issue(code: string, severity: Issue['severity'], message: string, line?: number) {
    const id = code + message
    if (seen.has(id)) return
    seen.add(id)
    issues.push({ code, severity, message, line })
  }
  const add = (b: Block) => {
    blocks.push(b)
    stats[b.type] = (stats[b.type] ?? 0) + 1
  }
  const media: string[] = [],
    files = d.assets ?? []
  let title = d.title || meta.title || '',
    usedH1 = false
  const checked = new Map<string, ReturnType<typeof inspectImage>>()
  function match(path: string, line: number, cover = false) {
    const name = safePath(path)
    if (editorImage(path)) {
      issue(
        'editor-image',
        'error',
        ricoId(path)
          ? '图片只有编号。若来自 Rico MD，请保留原文页，等预览图显示后点「补齐图片」。'
          : '只有原编辑器的图片引用，缺少图片文件。点「补齐图片」粘贴图文、选择原图或含图 ZIP。',
        line,
      )
      return ''
    }
    if (!localPath(name)) {
      issue('image-source', 'error', '图片需用目录内的相对路径，网络图片请先保存到本地再替换。', line)
      return ''
    }
    let file = files.find((a) => a.path === name)
    if (!file && !name.includes('/')) {
      const found = files.filter((a) => a.path.endsWith('/' + name))
      if (found.length > 1) {
        issue('ambiguous-image', 'error', '有多张同名图片，请写明目录 ' + name, line)
        return name
      }
      file = found[0]
    }
    if (!file) {
      issue('missing-image', 'error', '缺少图片 ' + name, line)
      return name
    }
    try {
      const size = checked.get(file.path) ?? inspectImage(file.data)
      checked.set(file.path, size)
      if (cover && Math.abs(size.w / size.height - 2.5) > 0.12)
        issue('crop', 'warn', '封面比例偏离 5:2，X 可能会裁掉边缘，请核对预览。', line)
      if (size.w < (cover ? 1200 : 760))
        issue('resolution', 'warn', file.path + ' 宽度仅 ' + size.w + ' 像素，放大后可能模糊。', line)
    } catch (e) {
      issue('invalid-image', 'error', name + ' · ' + describe(e), line)
    }
    return file.path
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(source))
    issue('control', 'error', '检测到不可显示的控制字符，请清理。')
  if (/[\u200B\u202A-\u202E\u2066-\u2069\uFEFF]/.test(source))
    issue('hidden', 'warn', '包含零宽字符或文本方向控制符，可能影响显示。')
  if (/(?:^|\s)(?:file:\/\/|\/Users\/|\/home\/|[A-Z]:\\Users\\)/im.test(source))
    issue('private-path', 'warn', '正文疑似包含本机文件路径，请核实是否要保留。')
  if (/\[\^[^\]\n]+\]|\$[^$\n]+\$/.test(source))
    issue('literal', 'warn', '脚注和数学式可能按原文显示，请核对预览。')
  if (!isText && skip) issue('meta', 'info', '已读取文首元数据，其余元数据不会写入正文。')
  if (d.title && meta.title && d.title !== meta.title)
    issue('title-override', 'warn', '标题栏覆盖了文首元数据中的标题。')
  function image(path: string, caption: string, line: number, alt = '') {
    const asset = match(path, line)
    media.push(asset)
    add({ type: 'image', text: '', asset, line, imageName: alt || undefined })
    if (caption) {
      issue(
        'caption',
        'warn',
        article ? '图注将紧随图片作为独立段落保存，未写入原生字幕栏。' : '图片说明将作为帖子正文保留。',
        line,
      )
      add({ type: 'caption', text: caption, line })
    }
  }
  function embed(url: string, line: number) {
    const id = tweetId(url)
    if (!id) return false
    add({ type: 'tweet', text: url, tweet: id, line })
    issue(
      'embed',
      article ? 'info' : 'warn',
      article
        ? '独立状态链接将转为原生嵌入帖，原帖可见性需在 X 上复核。'
        : '引用帖保留为状态链接，是否展开卡片由 X 决定。',
      line,
    )
    return true
  }
  // One item can span several paragraphs, or be split by an inline image.
  type ListItem = { indent: string; marker: string; started: boolean }
  function paragraph(tokens: Token[], type: Block['type'], line: number, index?: number, item?: ListItem) {
    let underline = false
    let runs: Run[] = []
    let blockLine = line
    function flush(beforeImage = false) {
      // Marked can put an image on its own line inside a single paragraph.
      // The separate media block already provides the two line boundaries.
      if (beforeImage && runs.length) {
        const last = runs.at(-1)!
        last.text = last.text.replace(/[ \t]*\n[ \t]*$/, '')
        if (!last.text) runs.pop()
      }
      let text = runs.map((r) => r.text).join('')
      if (text.trim()) {
        if (blocks.at(-1)?.type === 'caption' && blocks.at(-1)?.text === text) {
          issue('duplicate-caption', 'info', '已合并紧邻图片的重复图注。', line)
        } else {
          let blockType = type
          if (item) {
            const prefix = item.indent + (item.started ? '' : item.marker)
            if (item.started && (type === 'ul' || type === 'ol')) blockType = 'p'
            if (prefix) {
              runs.unshift({ text: prefix })
              text = prefix + text
            }
            item.started = true
          }
          if (text.length > 2400)
            issue('paragraph', 'warn', '有较长的连续段落，请在窄屏预览中检查可读性。', line)
          add({ type: blockType, text, runs, line: blockLine, index })
        }
      }
      runs = []
    }
    function walk(tokens: Token[], styles: Style[] = [], href?: string, tokenLine = line) {
      function push(text: string, code = false) {
        if (text)
          runs.push({
            text,
            underline: underline || undefined,
            code: code || undefined,
            styles: styles.length ? styles : undefined,
            href,
          })
      }
      for (const [i, t] of tokens.entries()) {
        const here = tokenLine
        tokenLine += t.raw.split('\n').length - 1
        switch (t.type) {
          case 'checkbox':
            // Marked puts the checkbox inside the paragraph in loose lists.
            break
          case 'strong':
          case 'em':
          case 'del':
            stats.style = (stats.style || 0) + 1
            walk(
              t.tokens ?? [],
              [...styles, t.type === 'strong' ? 'Bold' : t.type === 'em' ? 'Italic' : 'Strikethrough'],
              href,
              here,
            )
            break
          case 'link': {
            if (!webLink(t.href)) {
              issue(
                'unsafe-url',
                'error',
                '链接需为有效的 HTTP 或 HTTPS 地址，不能带账号密码或本地路径。',
                line,
              )
              push(t.text)
              break
            }
            stats.link = (stats.link || 0) + 1
            if (t.tokens?.some((sub: Token) => sub.type === 'image')) {
              issue('linked-image', 'warn', '带链接的图片会独立成块，目标网址放在图片之后。', line)
              walk(t.tokens, styles, undefined, here)
              runs.push({ text: t.href, href: t.href })
            } else if (!article || !t.tokens?.length) pushLink(t as Tokens.Link)
            else walk(t.tokens, styles, t.href, here)
            break
          }
          case 'br':
            if (tokens[i - 1]?.type !== 'image') push('\n')
            break
          case 'image': {
            const prev = tokens[i - 1],
              next = tokens[i + 1]
            const startsLine = !prev || prev.type === 'checkbox' || /\n[ \t]*$/.test(prev.raw)
            const endsLine = !next || next.type === 'br' || /^[ \t]*\n/.test(next.raw)
            if (!startsLine || !endsLine)
              issue('inline-image', 'warn', '行内图片会移到独立区块，请核对前后文。', here)
            flush(true)
            image(t.href, t.title || '', here, t.text)
            blockLine = tokenLine + (next && endsLine ? 1 : 0)
            break
          }
          case 'codespan':
            issue('inline-code', 'info', '行内代码保留内容，按普通文字显示。', line)
            push(t.text, true)
            break
          case 'html':
            if (/^<\/?u>$/i.test(t.raw)) {
              underline = !t.raw.includes('/')
              issue('underline', 'warn', 'X 没有下划线样式，保留文字并去掉下划线。', line)
              break
            }
            if (/^<br\s*\/?>$/i.test(t.raw)) {
              push('\n')
              break
            }
            issue('html', 'warn', 'HTML 标签会按可见文字保留。', line)
            push(t.raw)
            break
          case 'text':
          case 'escape': {
            if ('tokens' in t && t.tokens) {
              walk(t.tokens, styles, href, here)
              break
            }
            const raw = t.text ?? t.raw
            const text = literal(tokens[i - 1]?.type === 'image' ? raw.replace(/^[ \t]*\n/, '') : raw)
            if (/!\[[^\[\]]*\]\(|!\[\[[^\]]*$/.test(text))
              issue('malformed-image', 'error', '图片标记不完整，可能会将文件名直接写入正文。', line)
            if (/\*\*\S[^*]*$/.test(text))
              issue('open-bold', 'warn', '有疑似未闭合的粗体标记，请检查原稿。', line)
            let from = 0
            for (const found of text.matchAll(obsidian)) {
              push(text.slice(from, found.index))
              flush()
              image(found[1], '', line)
              from = found.index + found[0].length
            }
            push(text.slice(from))
            break
          }
          default:
            issue('unsupported', 'warn', '未识别的 Markdown 会按原文保留，请检查。', line)
            push(t.raw)
        }
        function pushLink(link: Tokens.Link) {
          runs.push({ text: literal(link.text), href: link.href, styles })
        }
      }
    }
    walk(tokens)
    flush()
  }
  function parse(
    tokens: Token[],
    start: number,
    style?: 'quote' | 'ol' | 'ul' | 'p',
    depth = 0,
    ord = 1,
    listItem?: ListItem,
  ) {
    let line = start
    for (const t of tokens) {
      const raw = t.raw.trim()
      switch (t.type) {
        case 'heading': {
          const name = (t.tokens as Token[])
            .map((v) => ('text' in v ? v.text : v.raw))
            .join('')
            .trim()
          if (article && t.depth === 1 && !usedH1) {
            usedH1 = true
            if (!title) title = name
            if (title === name) break
            issue('extra-title', 'warn', '标题栏与首个一级标题不同，后者保留为正文章节。', line)
          }
          if (t.depth > 3) issue('heading-depth', 'warn', '文章正文仅保留两级标题，较深标题已合并。', line)
          paragraph(t.tokens ?? [], t.depth <= 2 ? 'h1' : 'h2', line)
          break
        }
        case 'space':
        case 'def':
        case 'checkbox':
          break
        case 'blockquote':
          parse(t.tokens ?? [], line, 'quote', depth + 1)
          break
        case 'list': {
          if (depth > 0)
            issue(
              'nested-list',
              'warn',
              '嵌套列表会转成带缩进标记的文本，避免 X 把所有层级渲染成同一级；引用中的列表会保留引用样式。',
              line,
            )
          let i = t.ordered ? Number(t.start) : 1,
            l = line
          const nested = depth > 0
          // Bound whitespace on narrow displays. Deeper items carry an explicit level.
          const indent = '　'.repeat(Math.min(depth, 6))
          const level = depth > 6 ? 'L' + (depth + 1) + ' ' : ''
          if (article && !nested && i !== 1)
            issue('list-start', 'warn', '有序列表在 X 中可能从 1 开始。', line)
          for (const item of t.items as Tokens.ListItem[]) {
            const task = item.task ? (item.checked ? '☑ ' : '☐ ') : ''
            const marker = nested ? level + (t.ordered ? `${i}. ` : '↳ ') + task : task
            const current = { indent, marker, started: false }
            const first = blocks.length
            parse(
              item.tokens,
              l,
              nested && style === 'quote' ? 'quote' : nested ? 'p' : t.ordered ? 'ol' : 'ul',
              depth + 1,
              i++,
              current,
            )
            // A task consisting solely of media still needs its checked state.
            if (task && !current.started && blocks[first]?.type === 'image') {
              const type = style === 'quote' ? 'quote' : 'p'
              blocks.splice(first, 0, { type, text: indent + task.trim(), line: l })
              stats[type] = (stats[type] ?? 0) + 1
            }
            l += item.raw.split('\n').length - 1
          }
          break
        }
        case 'code': {
          const fence = t.raw.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
          if (
            (fence &&
              !new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(
                raw.split('\n').at(-1) ?? '',
              )) ||
            (fence && !raw.includes('\n'))
          ) {
            issue('code-open', 'error', '代码块未闭合，后续文字可能被当成代码。', line)
          }
          if (t.text.split('\n').some((s: string) => s.length > 95))
            issue('code-width', 'warn', '代码含超长行，窄屏可能需要横向滚动。', line)
          const lang = (t.lang ?? '').split(/\s+/)[0]
          add({
            type: 'code',
            text: t.text,
            line,
            lang: /^[\w.+#-]{1,32}$/.test(lang) ? lang : 'plaintext',
          })
          break
        }
        case 'table': {
          const grid: Tokens.TableCell[][] = [t.header, ...t.rows]
          if (
            grid.length > 20 ||
            grid[0].length > 4 ||
            grid.some((row) => row.some((c) => c.text.length > 80))
          )
            issue('wide-table', 'warn', '表格较宽或较长，请检查移动端换行和首尾列。', line)
          if (/!\[|<(?:script|iframe)|\]\(\s*(?:javascript|file|data):/i.test(raw))
            issue('table-content', 'error', '表格中的图片或特殊链接无法安全转换，请移到表格外。', line)
          add({ type: 'table', text: raw, cells: grid.map((row) => row.map((c) => c.text)), line })
          break
        }
        case 'hr':
          add({ type: 'hr', line, text: '' })
          break
        case 'paragraph':
        case 'text': {
          if (!style && embed(raw, line)) break
          const segments = raw.split('\n')
          if (
            !style &&
            t.type === 'paragraph' &&
            segments.length > 1 &&
            segments.some((s) => tweetId(s.trim()))
          ) {
            let group: string[] = [],
              number = line
            const emit = () => {
              if (group.length) paragraph(marked.Lexer.lexInline(group.join('\n')), 'p', number)
              group = []
            }
            for (const [i, s] of segments.entries()) {
              if (tweetId(s.trim())) {
                emit()
                embed(s.trim(), line + i)
                number = line + i + 1
              } else group.push(s)
            }
            emit()
            break
          }
          if (/^\$\$[\s\S]+\$\$/.test(raw)) {
            issue('formula', 'warn', '块级公式保留 LaTeX 原文。本版网页接口尚未验证数学区块。', line)
            add({ type: 'p', text: raw, line })
            break
          }
          if (/^!\[\[[^\]\n]+\]\]$/.test(raw)) {
            image(raw.slice(3, -2).split('|')[0], '', line)
            break
          }
          paragraph(
            t.tokens ?? [{ type: 'text', text: t.text, raw: t.raw }],
            style ?? 'p',
            line,
            ord,
            listItem,
          )
          break
        }
        default:
          issue('raw', 'warn', '部分扩展语法或 HTML 按原文保留。', line)
          if (raw) add({ type: style ?? 'p', text: raw, line })
      }
      line += t.raw.split('\n').length - 1
    }
  }
  if (isText) {
    if (source.trim()) add({ type: 'p', text: source, line: 1 })
  } else {
    try {
      parse(marked.lexer(preserveFootnotes(source), { gfm: true }), 1 + skip)
    } catch {
      issue('parse', 'error', '无法完整解析 Markdown，请检查嵌套层数或切换为纯文本。')
    }
  }
  if (d.quote) {
    const quote = d.quote
    if (!tweetId(quote)) issue('bad-quote', 'error', '引用地址应为完整的 x.com 或 twitter.com 帖子链接。')
    else if (!blocks.some((b) => b.tweet === tweetId(quote)) && !source.includes(d.quote)) embed(d.quote, 1)
  }
  for (const path of d.attachments ?? []) image(path, '', 1)
  if (article && d.attachments?.length) issue('attachments', 'info', '独立附件将追加在文章末尾。')
  let cover: string | undefined,
    postText = '',
    weight = 0
  if (article) {
    if (!title) issue('missing-title', 'error', '文章需要标题，请添加首行 # 标题，或设置独立标题。')
    if ([...title].length > 100)
      issue('long-title', 'warn', '标题较长，请检查 X 标题输入框限制和截断情况。')
    if (!blocks.some((b) => b.type !== 'hr')) issue('empty', 'error', '还没有文章正文。')
    const side = files.find((f) => /^cover\.(?:jpe?g|png|webp)$/i.test(f.path))?.path
    const selected = d.cover ?? meta.cover ?? side ?? media[0]
    if (selected) {
      cover = match(selected, 1, true)
      if (d.cover == null && !meta.cover)
        issue(
          'auto-cover',
          'info',
          side ? '已识别同目录封面 ' + side : '将首张正文图同时用作封面，原图保留在正文中。',
        )
    } else issue('no-cover', 'warn', '没有封面，保存后请在 X 内检查封面。')
    if (blocks.length > 2000) issue('too-many', 'error', '单篇超过 2000 个区块，请分稿处理。')
  } else {
    postText = postParts(blocks).join('').replace(/^\n+/, '')
    if (title && !postText.startsWith(title)) postText = title + (postText ? '\n\n' + postText : '')
    const parsed = twitter.parseTweet(postText)
    weight = parsed.weightedLength
    if (weight > 25000) issue('over-max', 'error', '帖子加权长度超过 25000，请缩短或转成文章。')
    else if (weight > 280) {
      if (!longPosts)
        issue(
          'long-post',
          'warn',
          '超过普通帖上限 ' + (weight - 280) + ' 个加权字符。网页长帖草稿可能被拒绝，回读前请保留本地稿。',
        )
    } else if (!parsed.valid && postText.trim())
      issue('post-invalid', 'error', 'X 字符检查未通过，请核对异常字符。')
    if (!postText.trim() && !media.length) issue('empty', 'error', '帖子需要文字或图片。')
    if (media.length > 4) issue('post-images', 'error', '帖子最多使用 4 张静态图片。')
    if (media.length) issue('post-media', 'info', '图片按正文顺序作为帖子附件，位置由 X 排列。')
    if (
      blocks.some((b) => !['p', 'tweet', 'image'].includes(b.type)) ||
      stats.style ||
      blocks.some((b) => b.runs?.some((v) => v.href && v.text !== v.href))
    )
      issue(
        'flatten',
        'warn',
        '普通帖按纯文本保存。标题、列表、引用、表格、代码会转成可读文字，链接保留网址。',
      )
    if (d.cover || meta.cover) issue('post-cover', 'warn', '帖子没有独立封面，请将图片放入正文。')
    title =
      title ||
      postText
        .split('\n')
        .find((t) => t.trim())
        ?.slice(0, 95) ||
      ''
  }
  if (files.some((a) => !media.includes(a.path) && a.path !== cover))
    issue('unused', 'info', '未被引用的本地图片不会上传。')
  if (blocks.some((b) => /\S{150}/.test(b.text) && !['table', 'code'].includes(b.type)))
    issue('long-word', 'warn', '存在很长的连续文字，请检查窄屏折行。')
  const layout = checkLayout(blocks, d.kind)
  issues.push(...layoutHints(layout))
  const errors = issues.filter((i) => i.severity === 'error').length
  return {
    kind: d.kind,
    postLimit: longPosts ? 25000 : 280,
    title,
    blocks,
    issues,
    layout,
    media,
    cover,
    postText,
    weight,
    stats,
    errors,
    warnings: issues.filter((i) => i.severity === 'warn').length,
    ok: !errors,
  }
}
