// Reproduce cross-editor paste in a disposable extension profile. No host
// clipboard, web session, network or personal documents are used.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'

const png = (name) => readFileSync('examples/' + name + '.png')
const data = (name) => 'data:image/png;base64,' + png(name).toString('base64')
async function paste(target, payload) {
  return target.evaluate((el, { plain, md, html, files }) => {
    const clip = new DataTransfer()
    if (plain) clip.setData('text/plain', plain)
    if (md) clip.setData('text/markdown', md)
    if (html) clip.setData('text/html', html)
    for (const [name, value] of files || []) {
      const bytes = Uint8Array.from(atob(value.split(',')[1]), (c) => c.charCodeAt(0))
      clip.items.add(new File([bytes], name, { type: 'image/png' }))
    }
    return !el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: clip, bubbles: true, cancelable: true }),
    )
  }, payload)
}
export async function checkImagePaste(page, snapshot) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.locator('.editor textarea')
  const first = 'img-1700000000001-aaaaaaa',
    second = 'img-1700000000002-bbbbbbb'
  const md =
    '# 海边手记\n\n**光线**\n![清晨](img://' +
    first +
    ' "图一")\n\n正文改动\n\n![黄昏](img://' +
    second +
    ')\n\n结尾'
  const img = (id, name, alt) =>
    '<img alt="' + alt + '" data-image-id="' + id + '" src="' + data(name) + '"/>'
  const flow = img(first, 'flow', '清晨'),
    stack = img(second, 'stack', '黄昏')
  const html =
    '<h1>海边手记</h1><p><strong>光线</strong></p>' + flow + '<p>中段</p>' + stack + '<p>结尾</p>'
  const checkImages = async () => {
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.article .contentImg').length === 2 &&
        [...document.querySelectorAll('.article .contentImg')].every((el) => el.naturalWidth > 0),
    )
    const urls = await page.locator('.article .contentImg').evaluateAll((els) => els.map((i) => i.src))
    assert.ok(urls[0] === data('flow') && urls[1] === data('stack'), 'images should follow source order')
    assert.equal(await page.locator('.missingBar').count(), 0)
  }
  await input.fill('')
  assert(await paste(input, { plain: '无图的纯文本', html, files: [['image.png', data('flow')]] }))
  await checkImages()
  assert.equal(await page.locator('.article h1').textContent(), '海边手记')
  assert.equal(await page.locator('.article strong').textContent(), '光线')
  const rich = await input.inputValue()
  assert(!rich.includes('base64') && !rich.includes('img://') && rich.includes('中段'))
  assert.equal((rich.match(/!\[/g) || []).length, 2)
  await input.fill('前文\n\n替换这里\n\n后文')
  await input.evaluate((el) => el.setSelectionRange(4, 8))
  assert(await paste(input, { plain: '渲染后的文本', md, html: stack + flow }))
  await checkImages()
  const mixed = await input.inputValue()
  assert(mixed.startsWith('前文\n\n# 海边手记') && mixed.endsWith('结尾\n\n后文'))
  assert(mixed.includes('"图一"') && mixed.includes('正文改动'))
  assert.equal(await input.evaluate((el) => el.selectionStart), mixed.indexOf('\n\n后文'))
  await input.fill('')
  assert(await paste(input, { plain: md }))
  await button('补齐图片').click()
  await button('授权 Rico MD 并匹配').waitFor()
  assert.equal(await input.inputValue(), md)
  await page.evaluate(() => {
    window.originalPermissionRequest = chrome.permissions.request
    chrome.permissions.request = async (access) => {
      window.ricoScope = access
      return false
    }
  })
  await button('授权 Rico MD 并匹配').click()
  await page.getByText(/未授权 Rico MD/).waitFor()
  assert.deepEqual(
    await page.evaluate(() => {
      chrome.permissions.request = window.originalPermissionRequest
      return window.ricoScope
    }),
    { origins: ['https://md.ricoui.com/*'] },
  )
  assert.equal(await input.inputValue(), md)
  await button('取消').click()
  await button('补齐图片').click()
  await page.getByText('已匹配 0 / 2').waitFor()
  await snapshot(page, 'repair-open')
  // A different ID with the same alt text must not fill a private slot.
  assert(await paste(page.locator('dialog'), { html: img('other-id', 'flow', '清晨') }))
  await page.getByText(/未找到唯一匹配/).waitFor()
  assert(await button('应用补图').isDisabled())
  assert(await paste(page.locator('dialog'), { plain: '不可覆盖正文', html: stack + flow }))
  await page.getByText('已匹配 2 / 2').waitFor()
  await button('取消').click()
  assert.equal(await input.inputValue(), md)
  await button('补齐图片').click()
  const zip = zipSync({
    ['文稿/images/黄昏-' + second + '.png']: png('stack'),
    ['文稿/images/清晨-' + first + '.png']: png('flow'),
    '文稿/文章.md': strToU8('# 不应替换正文'),
  })
  await page
    .getByLabel('选择补图文件')
    .setInputFiles({ name: '文稿.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) })
  await page.getByText('已匹配 2 / 2').waitFor()
  await page.setViewportSize({ width: 320, height: 750 })
  assert(
    await page
      .locator('dialog')
      .evaluate((el) =>
        [el, ...el.querySelectorAll('.repairRow,.modalFooter,.modalBody')].every(
          (n) => n.scrollWidth <= n.clientWidth + 1,
        ),
      ),
  )
  await snapshot(page, 'repair-narrow')
  await button('取消匹配第 2 张').click()
  await page.getByText('已匹配 1 / 2').waitFor()
  await button('应用补图').click()
  await page.getByText('1 张图片只有引用').waitFor()
  await button('补齐图片').click()
  const pick = page.waitForEvent('filechooser')
  await button('选图').click()
  await (await pick).setFiles('examples/stack.png')
  await page.getByText('已匹配 1 / 1').waitFor()
  await button('应用补图').click()
  await page.setViewportSize({ width: 1512, height: 950 })
  await checkImages()
  const repaired = await input.inputValue()
  assert(repaired.includes('正文改动') && repaired.includes('"图一"') && !repaired.includes('img://'))
  await input.press('Control+s')
  await page.waitForFunction(() => document.querySelector('.saveMark')?.textContent === '已存本地')
  await page.reload()
  await checkImages()
  assert.equal(await input.inputValue(), repaired)
  await input.fill('')
  assert(
    await paste(input, {
      plain: md,
      files: [
        ['黄昏.png', data('stack')],
        ['清晨.png', data('flow')],
      ],
    }),
  )
  await checkImages()
  assert((await input.inputValue()).includes('正文改动'))
  await input.fill('')
  assert(await paste(input, { plain: '正文也应保留', files: [['sample.png', data('stack')]] }))
  await page.waitForFunction(() => document.querySelector('.article .contentImg')?.naturalWidth > 0)
  assert((await input.inputValue()).includes('正文也应保留'))
  await input.fill('')
  assert(
    await paste(input, {
      html: '<script>throw new Error("should not run")</script><h1>安全</h1><img src="https://never.test/pixel.png" onerror="throw 1"/><iframe src="https://never.test/frame"></iframe><p>后文</p>',
    }),
  )
  await button('补齐图片').waitFor()
  assert.equal(await page.locator('.preview img').count(), 0)
  assert(!(await input.inputValue()).includes('onerror'))
  await input.fill('')
  console.log(
    'PASS · Markdown, HTML, file + text paste, private ID and ZIP repair, per-image fixes, cancellation, ordering, reload, inert remote markup',
  )
}

// Preauthorized only in the disposable system-test manifest. The intercepted
// source is a normal tab with object URLs of its own. The clipboard carries
// text/plain only, just like selecting the entire Markdown textarea.
export async function checkRicoPaste(ctx, origin, screenshot) {
  const page = await ctx.newPage()
  page.setDefaultTimeout(5000)
  await page.setViewportSize({ width: 380, height: 830 })
  const source = await ctx.newPage()
  source.setDefaultTimeout(5000)
  const sent = []
  const editor = 'https://md.ricoui.com/'
  const first = 'img-1700000000001-aaaaaaa',
    second = 'img-1700000000002-bbbbbbb'
  const text =
    '# 海边手记\n\n**晨光**\n![拍摄 1](img://' +
    first +
    ' "海面")\n\n正文\n\n![拍摄 2](img://' +
    second +
    ')\n\n结尾'
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.locator('.editor textarea')
  const problems = []
  page.on('pageerror', (e) => problems.push(e.message))
  await source.route('**/*', (r) => {
    if (r.request().url() === editor && r.request().resourceType() === 'document')
      return r.fulfill({
        contentType: 'text/html',
        body: '<textarea class="markdown-input"></textarea><section class="preview-container"></section>',
      })
    sent.push(r.request().url())
    return r.abort()
  })
  try {
    await source.goto(editor)
    await source.evaluate(
      ({ text, rows }) => {
        document.querySelector('textarea').value = text
        for (const [id, data] of rows) {
          const img = document.createElement('img')
          img.dataset.imageId = id
          const bytes = Uint8Array.from(atob(data.split(',')[1]), (c) => c.charCodeAt(0))
          img.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
          document.querySelector('section').append(img)
        }
      },
      {
        text,
        rows: [
          [second, data('stack')],
          ['img-1700000000044-unused', data('cover')],
          [first, data('flow')],
        ],
      },
    )
    const area = source.locator('textarea')
    await area.selectText()
    const plain = await area.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))
    assert.equal(plain, text)
    await page.goto(origin + 'index.html?side=1')
    await page.bringToFront()
    await page.locator('.app.pane-list .library .libraryActions,.app.pane-editor .editor').first().waitFor()
    if (await button('更多操作').isVisible()) await button('更多操作').click()
    else await button('新建').click()
    await button('新建文章').click()
    await input.waitFor()
    await page.waitForFunction(() => document.querySelector('textarea')?.value === '')
    assert(await paste(input, { plain }))
    await page.waitForFunction(() => document.querySelectorAll('.article .contentImg').length === 2)
    const repaired = await input.inputValue()
    assert.equal(
      repaired,
      text.replace('img://' + first, '拍摄-1.png').replace('img://' + second, '拍摄-2.png'),
    )
    const urls = await page.locator('.article .contentImg').evaluateAll((els) => els.map((el) => el.src))
    assert(urls[0] === data('flow') && urls[1] === data('stack'))
    assert.equal(await page.locator('.missingBar').count(), 0)
    assert.equal(await page.locator('.editor .panelFoot b').textContent(), '2')
    await screenshot(page, 'rico-plain')
    await button('预览').click()
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.article img')].every((el) => el.naturalWidth > 0),
    )
    await screenshot(page, 'rico-preview')
    await button('编辑').click()
    await input.fill('')
    assert(await paste(input, { plain: plain + '\n\n另一份内容' }))
    await page.getByText(/没有匹配的 Rico MD 原文/).waitFor()
    assert.equal(await input.inputValue(), plain + '\n\n另一份内容')
    await button('补齐图片').click()
    await button('从 Rico MD 匹配图片').click()
    await page.getByText('已匹配 2 / 2').waitFor()
    await screenshot(page, 'rico-manual')
    await button('应用补图').click()
    await page.locator('.missingBar').waitFor({ state: 'detached' })
    assert.equal(await input.inputValue(), repaired + '\n\n另一份内容')
    await button('更多操作').click()
    await button('新建帖子').click()
    await page.waitForFunction(() => document.querySelector('.editor textarea')?.value === '')
    // Editing the draft while the isolated-world script is running must win.
    await page.evaluate(() => {
      const execute = chrome.scripting.executeScript
      chrome.scripting.executeScript = async (opts) => {
        if (!Array.isArray(opts.args?.[0])) return execute(opts)
        chrome.scripting.executeScript = execute
        const result = await execute(opts)
        return new Promise((resolve) => {
          window.finishReading = () => resolve(result)
        })
      }
    })
    assert(await paste(input, { plain }))
    await page.waitForFunction(() => typeof window.finishReading === 'function')
    await input.fill(plain + '，修改后')
    await page.evaluate(() => window.finishReading())
    await page.getByText(/正文已改动，请点/).waitFor()
    assert.equal(await input.inputValue(), plain + '，修改后')
    assert.equal(await page.locator('.postBox img').count(), 0)
    // A missing preview still leaves a repairable slot at its original position.
    await source.evaluate((id) => {
      const image = document.querySelector('[data-image-id="' + id + '"]')
      window.restoreImage = () => image.setAttribute('data-image-id', id)
      image.removeAttribute('data-image-id')
    }, second)
    await input.fill('')
    assert(await paste(input, { plain }))
    await page.getByText(/还有 1 张请点/).waitFor()
    assert.equal(await input.inputValue(), plain.replace('img://' + first, '拍摄-1.png'))
    assert.equal(await page.locator('.postBox .contentImg').count(), 1)
    await source.evaluate(() => window.restoreImage())
    await input.fill('')
    assert(await paste(input, { plain }))
    await page.waitForFunction(() => document.querySelectorAll('.postBox .contentImg').length === 2)
    assert.equal(await input.inputValue(), repaired)
    assert.equal(await page.locator('.editor .panelFoot b').textContent(), '2')
    assert(!(await page.locator('.postText').textContent()).includes('img://'))
    await input.press('Control+s')
    await page.waitForFunction(() => document.querySelector('.sideSave')?.textContent === '已存本地')
    await source.close()
    await page.reload()
    await input.waitFor()
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.postBox .contentImg')].filter((el) => el.naturalWidth).length === 2,
    )
    assert.equal(await input.inputValue(), repaired)
    await button('预览').click()
    await screenshot(page, 'rico-post')
    await button('编辑').click()
    await input.fill('')
    assert(await paste(input, { plain }))
    await page.getByText(/请在同一浏览器里打开 Rico MD 原文/).waitFor()
    assert.equal(await input.inputValue(), plain)
    assert.equal(await page.locator('.missingBar').count(), 1)
    await input.press('Control+s')
    await page.waitForFunction(() => document.querySelector('.sideSave')?.textContent === '已存本地')
    assert.deepEqual(sent, [])
    assert.deepEqual(problems, [])
    console.log(
      'PASS · select all → text/plain paste, original Rico MD preview blobs, article + post, partial previews, delayed reads after edits, manual repair, offline reload, closed-tab fallback, zero network',
    )
  } catch (e) {
    console.error(
      'Rico paste fixture',
      (await page.locator('body').innerText()).slice(-400),
      problems,
      sent,
    )
    await screenshot(page, 'rico-failure')
    throw e
  } finally {
    if (!source.isClosed()) await source.close()
    await page.close()
  }
}
