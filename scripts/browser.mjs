// Runs only against a disposable Chromium profile and the local extension build.
import { mkdtempSync, readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || resolve('.playwright')
const { chromium } = await import('playwright')
const dir = mkdtempSync(join(tmpdir(), 'draftlane-test-')),
  ext = resolve('build/extension')
const id = JSON.parse(readFileSync('assets/identity.json', 'utf8')).id
const base = 'chrome-extension://' + id + '/index.html'
const out = resolve('local/qa')
mkdirSync(out, { recursive: true })
const ctx = await chromium.launchPersistentContext(dir, {
  channel: 'chromium',
  headless: true,
  locale: 'zh-CN',
  colorScheme: 'light',
  viewport: { width: 1512, height: 950 },
  args: [
    '--disable-gpu',
    '--disable-extensions-except=' + ext,
    '--load-extension=' + ext,
    '--disable-background-networking',
    '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
})
const problems = [],
  requests = []
function observe(p) {
  p.on('pageerror', (e) => problems.push(e.message))
  p.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) problems.push(m.text().slice(0, 240))
  })
  p.setDefaultTimeout(5000)
}
const snapshot = async (p, name) => {
  await p.bringToFront()
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  for (const fullPage of [false, true]) {
    try {
      await p.screenshot({
        path: join(out, name + '.png'),
        animations: 'disabled',
        fullPage,
        timeout: 3000,
      })
      return
    } catch {}
  }
  console.warn('Capture unavailable for ' + name)
}
const button = (p, name) => p.getByRole('button', { name, exact: true })
async function rpc(p, method, params = {}) {
  const packet = await p.evaluate(
    ({ method, params }) => chrome.runtime.sendMessage({ channel: 'draftlane-ui', method, params }),
    { method, params },
  )
  if (!packet?.ok) throw Error(packet?.error || 'No response')
  return packet.result
}
const page = ctx.pages()[0]
observe(page)
try {
  await ctx.route('**/*', (r) => {
    if (/^https?:/.test(r.request().url())) {
      requests.push(r.request().url())
      return r.abort()
    }
    return r.continue()
  })
  await page.goto(base)
  await page.getByText('从一份草稿开始').waitFor()
  assert.equal(
    (await page.evaluate(() => chrome.sidePanel.getPanelBehavior())).openPanelOnActionClick,
    true,
  )
  assert.equal((await page.evaluate(() => chrome.sidePanel.getOptions({}))).path, 'index.html?side=1')
  await snapshot(page, 'welcome')
  const state = await rpc(page, 'status')
  assert.equal(state.publishing, false)
  assert.equal(state.agent, false)
  await button(page, '导入文稿').click()
  const fixture = 'examples'
  const files = ['article.md', 'flow.png', 'stack.png', 'cover.png', 'post.txt'].map((p) =>
    resolve(fixture, p),
  )
  await page.getByLabel('选择导入文件').setInputFiles(files)
  await page.getByText('已选 2 份').waitFor()
  await snapshot(page, 'import')
  await button(page, '导入本地库').click()
  await page.locator('textarea').waitFor({ timeout: 15000 })
  await page.waitForFunction(() => document.querySelector('.heroImg')?.naturalWidth > 0, undefined, {
    timeout: 15000,
  })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  assert.equal(await page.locator('.article table').count(), 2)
  assert.equal(await page.locator('.article pre').count(), 2)
  assert.equal(await page.locator('.article img').count(), 3)
  await button(page, '关闭通知')
    .click()
    .catch(() => {})
  await snapshot(page, 'studio')
  await button(page, '连接 X 存草稿').click()
  await button(page, '授权并检测').waitFor()
  assert.equal((await rpc(page, 'status')).connection.phase, 'permission')
  await snapshot(page, 'permission')
  await button(page, '取消保存').click()
  assert.equal((await rpc(page, 'sync.jobs')).length, 0)
  const names = [
    '一级标题',
    '二级标题',
    '三级标题',
    '粗体',
    '斜体',
    '下划线',
    '行内代码',
    '链接',
    '有序列表',
    '无序列表',
    '引用',
    '代码块',
    '网络图片',
    '本地上传',
    '表格',
    '删除线',
    '任务列表',
    '分隔线',
    '引用 X 帖子',
    '块级公式',
  ]
  assert.deepEqual(
    await page.locator('.toolbar button').evaluateAll((els) => els.map((b) => b.title)),
    names,
  )
  await button(page, '切换明暗').click()
  await snapshot(page, 'dark')
  await button(page, '切换明暗').click()
  await page.reload()
  await page.locator('.article h1').waitFor()
  const library = await rpc(page, 'draft.list')
  assert.equal(library.total, 2)
  const sampleArticle = library.items.find((x) => x.kind === 'article')
  assert.equal(sampleArticle.errors, 0)
  assert.equal(sampleArticle.images, 2)
  assert.equal(library.items.find((x) => x.kind === 'post').weight, 462)
  await page.locator('.entryButton').filter({ hasText: '今天的海' }).click()
  await page.locator('.postText').waitFor()
  await snapshot(page, 'post')
  const original = await page.locator('textarea').inputValue()
  const pickMedia = page.waitForEvent('filechooser')
  await button(page, '本地上传').click()
  await (await pickMedia).setFiles(files[1])
  await page.locator('.gallery img').waitFor()
  assert.equal(await page.locator('textarea').inputValue(), original)
  await page.locator('.panelFoot .textAction').first().click()
  await button(page, '移出附件').click()
  await button(page, '完成').click()
  await page.locator('.gallery img').waitFor({ state: 'detached' })
  assert.equal(
    (await page.locator('.postText').innerText()).trim(),
    readFileSync(files.at(-1), 'utf8').trim(),
  )
  await page.locator('.entryButton').filter({ hasText: '海边的颜色' }).click()
  await page.locator('.article h1').waitFor()
  await page.getByRole('button', { name: /^导入检查/ }).click()
  await page.locator('.inspector').waitFor()
  await snapshot(page, 'inspector')
  await page.locator('.issue .link').first().click()
  await page.waitForFunction(() => document.querySelector('textarea').selectionEnd > 0)
  const selected = await page
    .locator('textarea')
    .evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))
  assert.match(selected, /flow\.png/)
  await button(page, '排版预览').click()
  const panel = await ctx.newPage()
  observe(panel)
  await panel.setViewportSize({ width: 380, height: 830 })
  await panel.goto(base + '?side=1')
  await panel.locator('.docName').filter({ hasText: '海边的颜色' }).waitFor()
  await button(panel, '更多操作').click()
  await button(panel, '导入文稿').waitFor()
  await button(panel, '同步记录').waitFor()
  await panel.keyboard.press('Escape')
  await panel.reload()
  await panel.locator('textarea').waitFor()
  await snapshot(panel, 'side')
  for (const width of [320, 340, 360, 380, 420, 540]) {
    await panel.setViewportSize({ width, height: 830 })
    assert.ok(
      await panel.evaluate(() =>
        [...document.querySelectorAll('.top,.docHead,.paneToggle,.panelFoot,.toolbar')].every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
      ),
      'panel overflow ' + width,
    )
  }
  await panel.setViewportSize({ width: 380, height: 830 })
  for (const width of [320, 390, 480, 730, 768, 940, 1080, 1160, 1280, 1400]) {
    await page.setViewportSize({ width, height: 780 })
    const layout = await page.evaluate(() => ({
      overflow: document.body.scrollWidth > innerWidth,
      tools: [...document.querySelectorAll('.toolbar button')].every(
        (b) => b.getBoundingClientRect().right <= innerWidth + 1,
      ),
      noOverflow: [...document.querySelectorAll('.toolbar,.top,.strip,.panelFoot')]
        .filter((e) => e.offsetWidth > 0)
        .every((e) => e.scrollWidth <= e.clientWidth + 1),
    }))
    assert.ok(
      !layout.overflow && layout.tools && layout.noOverflow,
      'width ' + width + ' ' + JSON.stringify(layout),
    )
  }
  await page.setViewportSize({ width: 1512, height: 950 })
  await panel.getByRole('button', { name: '预览', exact: true }).click()
  await panel.locator('.article h1').waitFor()
  await snapshot(panel, 'side-preview')
  await button(panel, '返回列表').click()
  assert.equal(await panel.locator('.entry').count(), 2)
  await snapshot(panel, 'side-list')
  await panel.locator('.entryButton').filter({ hasText: '今天的海' }).click()
  await panel.locator('textarea').waitFor()
  const initialTabs = ctx.pages().length
  await panel.locator('textarea').fill(original + '\n侧栏交接测试')
  await button(panel, '打开完整工作台').click()
  await page.locator('.postText').waitFor()
  assert.equal(ctx.pages().length, initialTabs)
  assert.equal(await page.locator('textarea').inputValue(), original + '\n侧栏交接测试')
  await panel.locator('textarea').fill(original)
  await button(panel, '返回列表').click()
  await page.bringToFront()
  await button(page, '新建').click()
  await button(page, '新建文章').click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === '')
  const input = page.locator('textarea')
  for (const [label, expected] of [
    ['一级标题', '# 文本'],
    ['三级标题', '### 文本'],
    ['粗体', '**文本**'],
    ['斜体', '*文本*'],
    ['下划线', '<u>文本</u>'],
    ['行内代码', '`文本`'],
    ['无序列表', '- 文本'],
    ['有序列表', '1. 文本'],
    ['引用', '> 文本'],
    ['代码块', '```\n文本\n```'],
    ['删除线', '~~文本~~'],
    ['任务列表', '- [ ] 文本'],
    ['块级公式', '$$\n文本\n$$'],
  ]) {
    await input.fill('文本')
    await input.selectText()
    await button(page, label).click()
    assert.equal(await input.inputValue(), expected, label)
  }
  await input.fill('')
  await button(page, '分隔线').click()
  assert.equal((await input.inputValue()).trim(), '---')
  await input.fill('链接文字')
  await input.selectText()
  await button(page, '链接').click()
  await page.getByLabel('网址').fill('https://example.com')
  await button(page, '插入').click()
  assert.ok((await input.inputValue()).startsWith('[链接文字](<https://example.com>'))
  await input.fill('')
  await button(page, '引用 X 帖子').click()
  await page.getByLabel('网址').fill('https://x.com/test/status/123456789')
  await button(page, '插入').click()
  await page.locator('.embed').waitFor()
  await button(page, '网络图片').click()
  await page.getByLabel('HTTPS 图片直链').fill('http://127.0.0.1/no.png')
  await button(page, '读取并插入').click()
  await page.getByText(/仅支持公开 HTTPS/).waitFor()
  await button(page, '关闭').click()
  await input.fill('小标题')
  await button(page, '二级标题').click()
  assert.equal(await input.inputValue(), '## 小标题')
  await input.fill('甲\n乙')
  await input.selectText()
  await button(page, '有序列表').click()
  assert.equal(await input.inputValue(), '1. 甲\n2. 乙')
  await input.fill('示例')
  await input.selectText()
  await button(page, '下划线').click()
  assert.equal(await input.inputValue(), '<u>示例</u>')
  await button(page, '查看原稿样式').click()
  await page.locator('.preview u').waitFor()
  await button(page, '切回 X 预览').click()
  await button(page, '表格').click()
  await button(page, '插入表格').click()
  await page.locator('.preview table').waitFor()
  const nestedSource =
    '# 层级测试\n\n- **GNM Shape**\n\n> - **GNM Head**\n> - **GNM Body**\n\n- 清单\n  - [x] 已办\n\n    说明\n  - [ ] 待办\n    - 三级\n      - 四级\n        - 五级'
  await input.fill(nestedSource)
  const article = page.locator('.preview .article')
  await article.getByText('层级测试').waitFor()
  assert.deepEqual(await article.locator('blockquote strong').allTextContents(), ['GNM Head', 'GNM Body'])
  assert.deepEqual(await article.locator('p').allTextContents(), [
    '　↳ ☑ 已办',
    '　说明',
    '　↳ ☐ 待办',
    '　　↳ 三级',
    '　　　↳ 四级',
    '　　　　↳ 五级',
  ])
  assert.equal(await input.inputValue(), nestedSource)
  await snapshot(page, 'nested-workbench')
  await input.fill('# 测试保存\n\n段落')
  await input.press('Control+s')
  await page.waitForFunction(() => document.querySelector('.saveMark')?.textContent === '已存本地')
  await panel.locator('.entryButton').filter({ hasText: '测试保存' }).waitFor()
  await panel.locator('.entryButton').filter({ hasText: '测试保存' }).click()
  const tag = await rpc(page, 'draft.list', { kind: 'article', q: '测试保存' })
  const current = tag.items[0]
  await input.fill('# 冲突保存\n\n我的内容')
  await rpc(page, 'draft.update', {
    id: current.id,
    version: current.version,
    patch: { source: '# 对方更新\n\nAgent 的内容' },
  })
  await page.getByText('其他窗口或 Agent 已修改此稿').waitFor()
  await button(page, '放弃本页修改并重载').click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value.startsWith('# 对方更新'))
  await button(page, '批量选择').click()
  await page.locator('.entries input').first().check()
  await button(page, '批量删除').click()
  await button(page, '确认删除').click()
  await page.waitForFunction(() => document.querySelectorAll('.entry').length === 2)
  await button(page, '回收站').click()
  await page.waitForFunction(() => document.querySelectorAll('.entry').length === 1)
  await button(page, '恢复').click()
  await button(page, '确认恢复').click()
  await page.waitForFunction(() => document.querySelectorAll('.entry').length === 0)
  assert.equal((await rpc(page, 'draft.list')).total, 3)
  await panel.close()
  await button(page, '打开侧边栏').click()
  await page.waitForFunction(
    async () => (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).length > 0,
    {},
    { timeout: 5500 },
  )
  console.log(
    'PASS · Chrome action configured, native SIDE_PANEL opened, resumed latest draft, switched to existing studio without duplicate tab',
  )
  assert.deepEqual(requests, [])
  assert.deepEqual(problems, [])
  console.log(
    'PASS · MV3, public samples, image attachment, reload, source jump, shared panel, 20 buttons, 10 viewport widths, edit conflict, trash/restore',
  )
} catch (e) {
  console.error(
    'Page sample:',
    (
      await page
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(0, 500),
    problems,
  )
  await snapshot(page, 'failure').catch(() => {})
  throw e
} finally {
  await ctx.close()
  rmSync(dir, { force: true, recursive: true })
}
