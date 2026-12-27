import { type Site, Declined, accountName } from '../core/sync.ts'
import type { Match, PostPayload } from '../core/wire.ts'
import { describe } from '../core/model.ts'
export const origins = ['https://x.com/*', 'https://upload.x.com/*']
async function candidates() {
  if (!(await chrome.permissions.contains({ origins })))
    throw new Declined('尚未授权 X 站点，请在稿屿侧边栏点击连接 X。')
  const tabs = (await chrome.tabs.query({ url: 'https://x.com/*' })).filter(
    (t) => !t.discarded && !t.incognito && !t.frozen && t.id != null,
  )
  const score = (t: chrome.tabs.Tab) =>
    Number(t.status === 'complete') * 4 + Number(isHome(t)) * 2 + Number(t.active)
  return tabs.sort((a, b) => score(b) - score(a) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
}
const isHome = (tab: chrome.tabs.Tab) => /^https:\/\/x\.com\/home(?:[/?#]|$)/.test(tab.url ?? '')
export async function findXTab() {
  return (await candidates())[0]
}
// Diagnostic only. A link alone is never proof that a session is available.
export async function visibleProfile(tabId: number) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    world: 'ISOLATED',
    func: () => {
      if (location.origin !== 'https://x.com') return
      const link = Array.from(
        document.querySelectorAll<HTMLAnchorElement>('a[data-testid="AppTabBar_Profile_Link"]'),
      ).find(
        (a) =>
          a.origin === location.origin &&
          a.getClientRects().length &&
          !a.closest('article,[data-testid="tweet"],[aria-hidden="true"],[hidden]'),
      )
      if (!link) return
      return /^[/]([a-z0-9_]{1,15})[/]?$/i.exec(link.pathname)?.[1]
    },
  })
  return frame?.result
}
async function message(id: number, method: string, args: object = {}) {
  let response
  try {
    response = await chrome.tabs.sendMessage(
      id,
      { channel: 'draftlane-site', method, ...args },
      { frameId: 0 },
    )
  } catch {
    throw new Error('X 标签页连接已断开。')
  }
  if (!response?.ok) {
    const reason = response?.reason || '连接 X 时响应异常。'
    if (response?.declined) throw new Declined(reason)
    throw new Error(reason)
  }
  return response.result
}
async function inspect(tab: chrome.tabs.Tab) {
  const id = tab.id!
  try {
    // Only the read-only identity probe may be retried after a navigation.
    // Don't inject another copy of the adapter for every image.
    const alive = await chrome.tabs
      .sendMessage(id, { channel: 'draftlane-site', method: 'ready' }, { frameId: 0 })
      .catch(() => undefined)
    if (alive?.result !== chrome.runtime.getManifest().version)
      await chrome.scripting.executeScript({
        target: { tabId: id, frameIds: [0] },
        world: 'ISOLATED',
        files: ['site.js'],
        injectImmediately: true,
      })
  } catch {
    throw new Declined('无法连接 X 页面，请刷新 x.com 并检查扩展的站点权限。')
  }
  return { id, handle: accountName(await message(id, 'account')) }
}
export async function resolveSession() {
  const tabs = await candidates()
  if (!tabs.length) throw new Declined('请在当前 Chrome 中打开并登录 x.com，保持一个 X 标签页。')
  // Prefer the homepage. Editor tabs often omit navigation. Inspect only
  // a bounded number of tabs and never replay a write on another tab.
  const selected = tabs.slice(0, 8)
  const active = tabs.find((t) => t.active)
  if (active && !selected.includes(active)) selected.push(active)
  const results = await Promise.allSettled(selected.map(inspect))
  const ok = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  const errors = results.flatMap((r, i) =>
    r.status === 'rejected' ? [{ reason: describe(r.reason), tab: selected[i] }] : [],
  )
  if (new Set(ok.map((x) => x.handle)).size > 1)
    throw new Declined('X 标签页显示不同账号。请刷新首页并关闭旧账号的标签页，再重新检测。')
  const conflict = errors.find(
    (e) =>
      /账号信息不一致|登录或验证页面|缺少 X 的请求防伪信息/.test(e.reason) &&
      (isHome(e.tab) || e.tab.active),
  )
  if (conflict || !ok.length) throw new Declined((conflict ?? errors[0])?.reason ?? '请先打开 X 首页。')
  return ok[0]
}
async function writeOrRead(method: string, handle: string, args: object) {
  let session
  try {
    session = await resolveSession()
  } catch (e) {
    throw new Declined(describe(e))
  }
  if (session.handle !== accountName(handle)) throw new Declined('当前 X 账号已切换，已停止写入。')
  return message(session.id, method, { handle, ...args })
}
// UI-only fallback when the user already has the unsent posts list open.
// Compare in-place. No other drafts, page text, or cookies leave the X tab.
async function visibleDraft(handle: string, body: PostPayload): Promise<boolean> {
  const { status, media_ids } = body.post_tweet_request
  if (media_ids.length || !status.trim() || status.length > 120 || /[…]|\.\.\.$/.test(status)) return false
  const tabs = (await candidates()).filter((t) =>
    /^https:\/\/x\.com\/compose\/post\/unsent\/drafts(?:[/?#]|$)/.test(t.url ?? ''),
  )
  for (const t of tabs) {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: t.id!, frameIds: [0] },
      world: 'ISOLATED',
      args: [status],
      func: (expected: string) => {
        if (location.origin !== 'https://x.com' || location.pathname !== '/compose/post/unsent/drafts')
          return false
        const dialog = document.querySelector('[role=dialog]') ?? document.querySelector('main')
        if (!dialog || !dialog.querySelector('[role=tab][aria-selected=true]')) return false
        const rows = Array.from(dialog.querySelectorAll<HTMLElement>('[role=button],button')).filter(
          (el) => {
            if (
              !el.getClientRects().length ||
              el.closest('article,header,nav,[role=tablist]') ||
              el.querySelector('video,img:not([alt]),[data-testid="tweetPhoto"]')
            )
              return false
            return (
              el.innerText.normalize('NFC') === expected.normalize('NFC') &&
              el.scrollHeight <= el.clientHeight + 2
            )
          },
        )
        return rows.length === 1
      },
    })
    if (result?.result && (await resolveSession()).handle === handle) return true
  }
  return false
}
async function lookup(handle: string, body: PostPayload): Promise<Match> {
  let result: Match
  try {
    result = await writeOrRead('lookup', handle, { body })
  } catch (e) {
    result = { state: 'unknown', detail: describe(e) }
  }
  if (result.state === 'multiple' || result.state === 'found') return result
  if ((await resolveSession()).handle !== handle) throw new Declined('X 账号已变化，请先切回原账号。')
  if (await visibleDraft(handle, body)) return { state: 'found', source: 'page' }
  return result
}
export const webSite: Site = {
  lookup,
  account: async () => (await resolveSession()).handle,
  upload: (handle, asset) => writeOrRead('upload', handle, { asset }),
  create: (handle, body) => writeOrRead('create', handle, { body }),
  cover: (handle, id, media) => writeOrRead('cover', handle, { id, media }),
  verify: (handle, id, body, media) => writeOrRead('verify', handle, { id, body, media }),
}
