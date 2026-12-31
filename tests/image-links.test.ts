import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import {
  imageLinks,
  missingLinks,
  matchPhotos,
  uniqueLinks,
  bindPhotos,
  replaceImages,
} from '../src/core/image-links.ts'
import { analyze } from '../src/core/analyze.ts'
import { buildPayload } from '../src/core/wire.ts'
import { archivePhotos, fromFiles, makeZip, withDataImages } from '../src/core/files.ts'
import { asData, type Input } from '../src/core/model.ts'

const one = 'img-1700000000001-aaaaaaa',
  two = 'img-1700000000002-bbbbbbb'
const first = 'img://' + one,
  second = 'img://' + two
const a = readFileSync('examples/flow.png'),
  b = readFileSync('examples/stack.png')
const firstPhoto = { path: '示意 图-' + one + '.png', data: asData(a, 'image/png') }
const secondPhoto = { path: '示意 图-' + two + '.png', data: asData(b, 'image/png') }
const syntax = '![示意 图](' + first + ' "图 1")'
const before = '# 原文\n\n正文 **强调**\n'
const source = before + syntax + '\n\n![示意 图](<' + second + '> "图 2")\n\n结尾'
const doc: Input = { kind: 'article', source }
test('编辑器私有地址可定位到实际行，阻止带缺图的文章和帖子写入', () => {
  for (const href of [
    first,
    'blob:https://writer.example/123',
    'file:///images/test.png',
    'attachment:one',
  ]) {
    for (const kind of ['article', 'post'] as const) {
      const input = { kind, source: before + '![示意 图](' + href + ')' }
      const r = analyze(input)
      assert.equal(r.ok, false)
      assert.equal(r.issues.find((i) => i.code === 'editor-image')?.line, 4)
      assert.equal(r.blocks.find((b) => b.type === 'image')?.imageName, '示意 图')
      assert.throws(() => buildPayload(r, ['1']))
      assert.equal(missingLinks(input).length, 1)
    }
  }
  assert.deepEqual(missingLinks({ ...doc, format: 'text' }), [])
})
test('按真实图片标记替换，不改代码、转义文字、链接和图片标题，重复图只存一份', () => {
  const examples = [
    '~~~md',
    syntax,
    '~~~',
    '',
    '    ' + syntax,
    '',
    '`' + syntax + '`',
    '',
    '\\' + syntax,
    '',
    '[普通链接](' + first + ')',
    '',
  ].join('\n')
  const raw =
    examples + '\n> ' + syntax + '\n\n- [![链接图](<' + first + '>)](https://example.org/)\n\n尾声'
  const input: Input = { kind: 'post', source: raw }
  const links = missingLinks(input)
  assert.equal(links.length, 2)
  assert.equal(uniqueLinks(links).length, 1)
  const updated = bindPhotos(input, links, matchPhotos(links, [firstPhoto]))
  assert(updated.source.startsWith(examples))
  assert.equal(updated.assets.length, 1)
  assert.ok(updated.source.endsWith('>)](https://example.org/)\n\n尾声'))
  assert.equal(imageLinks(updated.source).length, 2)
  assert.ok(updated.source.includes('"图 1"'))
  assert.equal(missingLinks({ ...input, ...updated }).length, 0)
  assert.equal(replaceImages('正文已变', links, new Map([[first, 'x.png']])), '正文已变')
})
test('同名图靠编号匹配，顺序以文稿为准，草稿与 ZIP 往返保留图片及图注', () => {
  const links = missingLinks(doc)
  const mapped = matchPhotos(links, [secondPhoto, firstPhoto])
  assert.equal(mapped.get(second)?.data, secondPhoto.data)
  const repaired = { ...doc, ...bindPhotos(doc, links, mapped) }
  const r = analyze(repaired)
  assert(r.ok)
  assert.deepEqual(
    r.media.map((p) => repaired.assets.find((a) => a.path === p)?.data),
    [firstPhoto.data, secondPhoto.data],
  )
  assert.deepEqual(
    r.blocks.filter((b) => b.type === 'caption').map((b) => b.text),
    ['图 1', '图 2'],
  )
  assert(!repaired.source.includes('img://'))
  assert.ok(repaired.source.startsWith(before))
  assert.equal(r.cover, r.media[0])
  const [back] = fromFiles(new Map([['roundtrip.zip', makeZip([repaired])]]))
  assert.equal(back.source, repaired.source)
  assert.deepEqual(back.assets, repaired.assets)
  const post = analyze({ ...repaired, kind: 'post' })
  assert.equal(post.ok, true)
  assert.equal(post.postText.includes('img://'), false)
  assert.equal(post.media.length, 2)
  assert.ok(buildPayload(post, ['111', '222']))
})
test('图片编号冲突、文件歧义、重复备选不猜测。支持唯一原文件名和 HTML 备选说明', () => {
  const links = missingLinks(doc)
  const [l] = links
  const generic = { path: '示意 图.png', data: firstPhoto.data }
  assert.equal(matchPhotos(links, [generic]).size, 0)
  assert.equal(matchPhotos([l], [secondPhoto], true).size, 0)
  assert.equal(matchPhotos([l], [{ ...generic, id: two }], true).size, 0)
  assert.equal(matchPhotos([l], [firstPhoto, { ...firstPhoto, data: secondPhoto.data }]).size, 0)
  assert.equal(matchPhotos([l], [generic]).size, 1)
  assert.equal(matchPhotos([l], [{ ...generic, path: 'image.png', alt: '示意 图' }]).size, 1)
  assert.equal(
    matchPhotos(links, [
      { ...generic, id: two },
      { ...generic, id: one },
    ]).size,
    2,
  )
  const existing = { path: 'assets/flow.png', data: firstPhoto.data }
  const other = { ...doc, assets: [existing], source: '![](flow.png)\n\n![](assets/stack.png)' }
  const [needed] = missingLinks(other)
  assert.equal(needed.href, 'assets/stack.png')
  assert.equal(matchPhotos([needed], [{ path: 'stack.png', data: secondPhoto.data }]).size, 1)
  assert.throws(() =>
    bindPhotos(doc, links, new Map([[first, { path: 'invalid.png', data: 'data:image/png;base64,YWJj' }]])),
  )
})
test('原位补图避免同名素材覆盖，保留封面，去重不重复添加素材', () => {
  const input = { ...doc, cover: 'pic.png', assets: [{ path: 'pic.png', data: firstPhoto.data }] }
  const repaired = bindPhotos(
    input,
    missingLinks(input),
    new Map([
      [first, { path: 'pic.png', data: secondPhoto.data }],
      [second, { path: 'x.png', data: firstPhoto.data }],
    ]),
  )
  assert.deepEqual(
    repaired.assets.map((a) => a.path),
    ['pic.png', '1-pic.png'],
  )
  assert.deepEqual(analyze({ ...input, ...repaired }).media, ['1-pic.png', 'pic.png'])
  assert.equal(input.source, source)
  assert.equal(input.assets.length, 1)
})
test('多处内嵌图共用本地文件。只转换代码外的内联图，纯文本不自动转图', () => {
  const data = firstPhoto.data
  const formatted = '![图](<' + data + '> "说明")'
  const input: Input = {
    kind: 'post',
    source: '`' + formatted + '` ' + formatted + '\n\n![第二处](' + data + ')',
  }
  const r = withDataImages(input)
  assert.equal(r.assets?.length, 1)
  assert.equal(r.source, '`' + formatted + '` ![图](<embedded-1.png> "说明")\n\n![第二处](embedded-1.png)')
  const plain = { ...input, format: 'text' as const }
  assert.equal(withDataImages(plain), plain)
})
test('编辑器单文档、全部文档 ZIP 支持带空格的图片名，补图只用图片，目录越界仍拒绝', () => {
  for (const all of [false, true]) {
    const md = source
      .replaceAll(first, (all ? '../' : '') + 'images/' + firstPhoto.path)
      .replaceAll(second, (all ? '../' : '') + 'images/' + secondPhoto.path)
    const packed = zipSync({
      ['示例/' + (all ? 'documents/' : '') + '正文.md']: strToU8(md),
      ['示例/images/' + secondPhoto.path]: b,
      ['示例/images/' + firstPhoto.path]: a,
      '示例/images/无关.png': b,
    })
    const [d] = fromFiles(new Map([['稿件.zip', packed]]))
    assert(analyze(d).ok)
    assert.equal(d.assets?.length, 2)
    assert(!d.source.includes('../'))
    const links = missingLinks(doc)
    assert.equal(matchPhotos(links, archivePhotos(packed)).size, 2)
  }
  const outside = zipSync({ 'article.md': strToU8('# 题\n\n![](../images/foo.png)'), 'images/foo.png': a })
  assert(!analyze(fromFiles(new Map([['outside.zip', outside]]))[0]).ok)
  assert.throws(() => archivePhotos(zipSync({ '../images/foo.png': a })))
  assert.throws(() => archivePhotos(zipSync({ 'dir/a.png': a, 'dir/%61.png': b })))
})

test('全选粘贴时独占一行的图片不多加空行，行内图片仍提示，保留段内换行和格式', () => {
  const assets = [{ path: 'pic.png', data: firstPhoto.data }]
  const image = '![配图](pic.png)'
  for (const br of ['\n', '  \n']) {
    const source = ['段内第一行\n**前文**', image, image, '[后文](https://example.org/)'].join(br)
    const post = analyze({ kind: 'post', source, assets })
    assert(!post.issues.some((i) => i.code === 'inline-image'))
    assert.deepEqual(
      post.blocks.map((b) => b.line),
      [1, 3, 4, 5],
    )
    assert.equal(post.blocks[0].text, '段内第一行\n前文')
    assert.deepEqual(post.blocks[0].runs?.at(-1)?.styles, ['Bold'])
    assert.equal(post.postText, '段内第一行\n前文\n\n后文 (https://example.org/)')
    const article = analyze({ kind: 'article', source: '# 文稿\n\n' + source, assets })
    assert.equal(article.blocks.at(-1)?.text, '后文')
    assert.equal(article.blocks.at(-1)?.runs?.[0].href, 'https://example.org/')
    assert.equal(article.blocks.at(-1)?.line, 7)
  }
  const inline = analyze({ kind: 'post', source: '前文' + image + '后文', assets })
  assert(inline.issues.some((i) => i.code === 'inline-image'))
})

test('同名预览图不能替代文中其他待补图片，也不能遮住按文件名引用的子目录图片', () => {
  const raw = '# 同名图片核对\n\n![原来的图](pic.png)\n\n' + syntax
  for (const assets of [[], [{ path: 'folder/pic.png', data: secondPhoto.data }]]) {
    const input = { ...doc, source: raw, assets }
    const links = missingLinks(input).filter((l) => l.href === first)
    const updated = bindPhotos(input, links, new Map([[first, { path: 'pic.png', data: firstPhoto.data }]]))
    assert.equal(updated.source, raw.replace(first, '1-pic.png'))
    const result = analyze({ ...input, ...updated })
    assert.equal(result.ok, !!assets.length)
    assert.deepEqual(result.media, [assets.length ? 'folder/pic.png' : 'pic.png', '1-pic.png'])
  }
})
