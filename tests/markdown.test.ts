import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { analyze } from '../src/core/analyze.ts'
import { buildPayload, type ArticlePayload } from '../src/core/wire.ts'
import { makeZip, fromFiles, fileInput, withDataImages } from '../src/core/files.ts'
import { type Input, normalize, inspectImage, tweetId } from '../src/core/model.ts'
import { fileItems } from '../src/bridge/local.ts'
const home = 'examples'
const examples = fileItems([{ path: home + '/article.md' }, { path: home + '/post.txt' }])
const [sampleArticle, samplePost] = examples
function article(source: string, other: Partial<Input> = {}) {
  return analyze({ kind: 'article', source: '# 标题\n\n' + source, ...other })
}
test('公开文章：正文与图序、标题、图注、表格、代码及 19 个实体', () => {
  const r = analyze(sampleArticle)
  assert.equal(r.errors, 0)
  assert.equal(r.cover, 'cover.png')
  assert.equal(r.stats.table, 2)
  assert.equal(r.stats.caption, 2)
  assert.equal(r.stats.code, 2)
  assert.equal(r.stats.h1, 8)
  assert.equal(r.stats.h2, 7)
  assert.deepEqual(r.media, ['flow.png', 'stack.png'])
  assert.equal(r.blocks.length, 74)
  assert.ok(r.title.includes('海边的颜色'))
  assert.equal(r.blocks.filter((b) => b.text === r.title).length, 0)
  const { content_state: cs } = buildPayload(r, ['231', '245']) as ArticlePayload
  assert.equal(cs.entity_map.length, 19)
  assert.deepEqual(
    cs.blocks
      .filter((b) => b.type === 'atomic')
      .map((b) => b.text)
      .every((t) => t === ' '),
    true,
  )
  const atoms = cs.entity_map.map((m) => m.value)
  assert.deepEqual(
    atoms.filter((e) => e.type === 'MEDIA').map((e) => e.data.media_items[0].media_id),
    ['231', '245'],
  )
  assert.equal(atoms.filter((e) => e.type === 'MARKDOWN').length, 4)
  assert.ok(
    atoms
      .filter((e) => e.type === 'MARKDOWN')
      .every((e) => e.mutability === 'Mutable' && e.data.markdown.startsWith('\n')),
  )
  assert.ok(cs.blocks.every((b) => !Object.hasOwn(b, 'depth')))
  for (const [i, b] of r.blocks.entries())
    if (b.type === 'image') assert.equal(r.blocks[i + 1].type, 'caption')
  assert.throws(() => buildPayload(r, ['1']))
})
test('公开帖子：按 UTF-8 读取全文，换行与示例链接不变，显示 462 加权字符', () => {
  const r = analyze(samplePost),
    raw = readFileSync(home + '/post.txt', 'utf8').trimEnd()
  assert.equal(r.weight, 462)
  assert.equal(r.postText, raw)
  assert.ok(r.ok && r.issues.some((i) => i.code === 'long-post'))
  assert.equal(analyze({ ...samplePost, format: 'markdown' }).postText, raw)
  assert.equal(analyze({ ...samplePost, format: 'markdown' }).blocks.length, 8)
  assert.equal(analyze({ kind: 'post', source: '汉'.repeat(140) }).weight, 280)
  assert.equal(analyze({ kind: 'post', source: 'https://example.org/path' }).weight, 23)
})
test('链接及强调按 UTF-16 定位，独立帖链接成为原生实体，标题仅写一次', () => {
  const r = article(
    '🌿 **加粗** 和 [链接](https://example.org) ~~去掉~~\n\nhttps://x.com/f/status/1234567890123456789?s=1\n\n> **粗引用**',
  )
  const state = (buildPayload(r, []) as ArticlePayload).content_state
  assert.equal(r.stats.tweet, 1)
  assert.deepEqual(state.blocks[0].inline_style_ranges[0], { style: 'Bold', offset: 3, length: 2 })
  assert.equal(state.blocks[2].type, 'blockquote')
  assert.equal(state.blocks[2].inline_style_ranges[0].style, 'Bold')
  assert.equal(state.entity_map[1].value.type, 'TWEET')
  assert.deepEqual(state.entity_map[1].value.data, { tweet_id: '1234567890123456789' })
  for (const link of [
    'https://notx.com/a/status/1',
    'https://x.com.evil.io/a/status/1',
    'https://x.com/a/status/1/photo/1',
  ])
    assert.equal(tweetId(link), undefined)
  assert.equal(tweetId('https://twitter.com/i/web/status/123'), '123')
})
test('Markdown 前置信息、嵌套、任务、下划线、行内代码和不支持格式', () => {
  const r = analyze({
    kind: 'article',
    source:
      '---\ntitle: "示例"\ncover: cover.png\n---\n# 示例\n\n<u>原稿</u>、`变量`  \n下一行\n\n- [x] 已办\n  - 子项\n\n#### 小标题\n\n<script>untrusted()</script>',
    assets: sampleArticle.assets,
  })
  assert.equal(r.title, '示例')
  assert.equal(r.blocks[0].runs?.[0].underline, true)
  assert.equal(r.blocks[0].runs?.find((v) => v.code)?.text, '变量')
  assert.equal(r.blocks[1].text, '☑ 已办')
  for (const code of ['underline', 'inline-code', 'nested-list', 'heading-depth', 'raw'])
    assert.ok(
      r.issues.some((i) => i.code === code),
      code,
    )
  assert.equal(r.blocks.at(-1)?.text, '<script>untrusted()</script>')
})
test('文章嵌套列表用缩进标记保留层级，顶层仍使用原生列表区块', () => {
  const r = analyze({
    kind: 'article',
    title: '嵌套清单',
    source: '- [x] 父项\n  - 子项\n    1. 孙项',
  })
  assert.deepEqual(
    r.blocks.map((b) => [b.type, b.text]),
    [
      ['ul', '☑ 父项'],
      ['p', '　↳ 子项'],
      ['p', '　　1. 孙项'],
    ],
  )
  assert.match(r.issues.find((i) => i.code === 'nested-list')?.message ?? '', /缩进标记/)
})
test('引用列表与普通嵌套任务保留勾选、链接、粗体和编号，续段不重复标记', () => {
  const r = article(
    '- **GNM Shape**\n\n> - [x] **GNM Head**\n> - [ ] GNM Body\n\n- 父项\n  1. [x] 🌿 [**文档**](https://example.org)\n\n     继续说明\n  2. [ ] 待办',
  )
  const { blocks } = (buildPayload(r, []) as ArticlePayload).content_state
  assert.deepEqual(
    blocks.map((b) => [b.type, b.text]),
    [
      ['unordered-list-item', 'GNM Shape'],
      ['blockquote', '　↳ ☑ GNM Head'],
      ['blockquote', '　↳ ☐ GNM Body'],
      ['unordered-list-item', '父项'],
      ['unstyled', '　1. ☑ 🌿 文档'],
      ['unstyled', '　继续说明'],
      ['unstyled', '　2. ☐ 待办'],
    ],
  )
  assert.ok(!r.issues.some((i) => i.code === 'unsupported'))
  assert.ok(blocks.every((b) => !Object.hasOwn(b, 'depth')))
  const linked = blocks[4]
  assert.equal(linked.inline_style_ranges[0].style, 'Bold')
  for (const { offset, length } of [linked.inline_style_ranges[0], linked.entity_ranges[0]])
    assert.equal(linked.text.slice(offset, offset + length), '文档')
})
test('图片不生成空箭头，图前后文字共用一次标记，纯图任务保留勾选', () => {
  const r = article(
    '- 父项\n  - ![](flow.png "示意图")\n  - 首段![](stack.png)后段\n  - ![[flow.png]]\n  - [x] ![](stack.png)',
    { assets: sampleArticle.assets },
  )
  const { blocks } = (buildPayload(r, ['1', '2', '3', '4']) as ArticlePayload).content_state
  assert.deepEqual(
    blocks.map((b) => (b.type === 'atomic' ? '图片' : b.text)),
    ['父项', '图片', '示意图', '　↳ 首段', '图片', '　后段', '图片', '　☑', '图片'],
  )
  assert.deepEqual(r.media, ['flow.png', 'stack.png', 'flow.png', 'stack.png'])
  const single = article('- 父项\n  - ![](flow.png)', { assets: sampleArticle.assets })
  assert.ok(!single.issues.some((i) => i.code === 'inline-image'))
  assert.equal(single.blocks.length, 2)
})
test('第五层继续缩进，深层用层级号区分，返回上层时恢复原缩进', () => {
  const lines = Array.from({ length: 9 }, (_, i) => '  '.repeat(i) + '- 节点')
  const r = article([...lines, '  - 回到第二层'].join('\n'))
  const { blocks } = (buildPayload(r, []) as ArticlePayload).content_state
  for (let i = 1; i < 7; i++) assert.equal(blocks[i].text, '　'.repeat(i) + '↳ 节点')
  assert.equal(blocks[7].text, '　'.repeat(6) + 'L8 ↳ 节点')
  assert.equal(blocks[8].text, '　'.repeat(6) + 'L9 ↳ 节点')
  assert.equal(blocks[9].text, '　↳ 回到第二层')
})
test('帖子适配保留可读列表、代码、表格、链接与引用', () => {
  const r = analyze({
    kind: 'post',
    source:
      '# 清单\n\n- **一**\n- 二\n\n> 引用\n\n```js\n  代码\n```\n\n| A | B |\n|---|---|\n|甲|乙|\n\n[项目](https://example.org)',
    quote: 'https://x.com/a/status/25',
  })
  assert.equal(
    r.postText,
    '清单\n\n• 一\n• 二\n\n│ 引用\n\n  代码\n\nA · B\n甲 · 乙\n\n项目 (https://example.org)\n\nhttps://x.com/a/status/25',
  )
  assert.equal(r.warnings >= 2, true)
  const payload = buildPayload(r, [])
  assert.deepEqual(Object.keys(payload), ['post_tweet_request'])
})
test('未闭合围栏、缺图、文件路径、危险链接、超限、空稿均不能同步', () => {
  for (const text of [
    '```ts\nlet v=1',
    '![图片](no.png)',
    '![图](../private.png)',
    '![图](https://pics.example.org/a.png)',
    '[x](javascript:alert%281%29)',
    '[file](file:///secret)',
    '\u0001',
    '',
  ]) {
    const r = article(text)
    assert.equal(r.ok, false, text)
    assert.throws(() => buildPayload(r, []))
  }
  assert.equal(analyze({ kind: 'post', source: '汉'.repeat(12800) }).ok, false)
  const many = Array(5).fill('![](flow.png)').join('\n\n')
  assert.equal(analyze({ kind: 'post', source: many, assets: sampleArticle.assets }).ok, false)
  assert.throws(() => inspectImage('data:image/png;base64,YWJj'))
  assert.throws(() =>
    normalize({ kind: 'post', source: '', assets: [{ path: '%2e%2e/secret', data: '' }] }),
  )
})
test('Obsidian 与内联图、图注去重、目录查找、Data URI', () => {
  const r = article('![[flow.png|500]]\n\n前![](stack.png "图注")后\n\n![](flow.png "图 A")\n\n图 A', {
    assets: sampleArticle.assets,
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.media, ['flow.png', 'stack.png', 'flow.png'])
  assert.equal(r.blocks.filter((b) => b.text === '图 A').length, 1)
  const input = withDataImages({ kind: 'post', source: '![](' + sampleArticle.assets![0].data + ')' })
  assert.equal(input.assets?.length, 1)
  assert.ok(analyze(input).ok)
})
test('压缩包往返不丢文稿或图片，拒绝不安全路径及目录外软链接', () => {
  const bytes = makeZip(examples)
  const result = fromFiles(new Map([['samples.zip', bytes]]))
  assert.deepEqual(result, examples)
  const dangerous = zipSync({ '../oops.md': new Uint8Array(3) })
  assert.throws(() => fromFiles(new Map([['bad.zip', dangerous]])))
  const root = mkdtempSync(join(tmpdir(), 'draftlane-security-'))
  try {
    writeFileSync(join(root, 'test.md'), '# 试\n\n![](outside.png)')
    symlinkSync(join(process.cwd(), home, 'flow.png'), join(root, 'outside.png'))
    assert.throws(() => fileItems([{ path: join(root, 'test.md') }]), /超出/)
  } finally {
    rmSync(root, { recursive: true })
  }
  assert.equal(fileInput('a.post.md', 'text').kind, 'post')
})
test('脚注不会被当成超链接定义丢失；帖子链接独占一行即嵌入', () => {
  const r = article('见例子[^a]\n\n[^a]: 这里是完整的脚注\n\n首段\nhttps://x.com/z/status/123\n下一段')
  assert.ok(r.ok)
  assert.equal(r.blocks[0].text, '见例子[^a]')
  assert.equal(r.blocks[1].text, '[^a]: 这里是完整的脚注')
  assert.deepEqual(
    r.blocks.slice(2).map((v) => v.type),
    ['p', 'tweet', 'p'],
  )
  assert.equal(r.blocks[3].tweet, '123')
})
test('纯文本帖子可以保留原文并直接绑定有顺序的图片', () => {
  const r = analyze({ ...samplePost, assets: sampleArticle.assets, attachments: ['stack.png', 'flow.png'] })
  assert.equal(r.postText, samplePost.source)
  assert.deepEqual(r.media, ['stack.png', 'flow.png'])
  assert.ok(r.ok)
  const p = buildPayload(r, ['92', '93'])
  assert.ok('post_tweet_request' in p)
  assert.deepEqual(p.post_tweet_request.media_ids, ['92', '93'])
})
test('跨宽度布局提示及异常图片语法', () => {
  const r = article('    ' + 'a'.repeat(80))
  assert.equal(r.layout.phone.scroll.length, 1)
  assert.equal(r.layout.desktop.scroll.length, 0)
  assert.equal(article('![图](open.png').ok, false)
})
test('开头的分隔线夹着网址时保留整段，不能误当元数据', () => {
  const r = analyze({ kind: 'article', title: '标题', source: '---\n\nhttps://example.com\n\n---\n\n正文' })
  assert.ok(r.blocks.some((b) => b.text === 'https://example.com'))
  assert.equal(r.stats.hr, 2)
})
