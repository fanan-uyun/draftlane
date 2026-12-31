import { readIdentity, NavigationPending } from './identity.ts'
import { createWebSite } from './x-api.ts'
import { Declined, AcceptedWithoutId } from '../core/sync.ts'
import { describe } from '../core/model.ts'

// Runs only on demand, in Chrome's isolated world. No page messages are accepted.
// A named anti-CSRF token stays in this context. Login cookies are never read or forwarded.
const scope = globalThis as typeof globalThis & { __draftlaneSite14?: boolean }
if (location.origin === 'https://x.com' && self === top && !scope.__draftlaneSite14) {
  scope.__draftlaneSite14 = true
  async function guard() {
    if (!globalThis.cookieStore) throw new Declined('浏览器不支持安全会话检查，请更新当前浏览器。')
    return (await cookieStore.get('ct0'))?.value
  }
  const site = createWebSite((url, options) => fetch(url, options), guard, readIdentity)

  // Only watch while navigation is missing. Send a wake-up, never the account
  // or any DOM data. The worker performs a new check across tabs.
  let observing = false
  let scheduled = false
  const observer = new MutationObserver(schedule)
  function stopWatching() {
    if (!observing) return
    observing = false
    observer.disconnect()
    window.removeEventListener('resize', schedule)
    document.removeEventListener('visibilitychange', schedule)
  }
  function schedule() {
    if (scheduled || !observing) return
    scheduled = true
    setTimeout(() => {
      scheduled = false
      if (!observing) return
      if (!chrome.runtime?.id) return stopWatching()
      try {
        readIdentity()
      } catch (e) {
        if (e instanceof NavigationPending) return
      }
      stopWatching()
      void chrome.runtime.sendMessage({ channel: 'draftlane-nav-ready' }).catch(() => {})
    }, 250)
  }
  async function account() {
    try {
      const handle = await site.account()
      stopWatching()
      return handle
    } catch (e) {
      if (e instanceof NavigationPending) {
        if (!observing) {
          observing = true
          observer.observe(document, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: [
              'aria-hidden',
              'hidden',
              'data-testid',
              'href',
              'aria-label',
              'style',
              'class',
            ],
          })
          window.addEventListener('resize', schedule)
          document.addEventListener('visibilitychange', schedule)
          schedule()
        }
        if (!(await guard())) throw new Declined('缺少 X 的请求防伪信息，请检查 X 登录状态。')
      } else stopWatching()
      throw e
    }
  }
  chrome.runtime.onMessage.addListener((m, sender, answer) => {
    if (sender.id !== chrome.runtime.id || sender.tab || m?.channel !== 'draftlane-site') return
    async function run() {
      switch (m.method) {
        case 'ready':
          return chrome.runtime.getManifest().version
        case 'account':
          return account()
        case 'upload':
          return site.upload(m.handle, m.asset)
        case 'create':
          return site.create(m.handle, m.body)
        case 'cover':
          return site.cover(m.handle, m.id, m.media)
        case 'lookup':
          return site.lookup!(m.handle, m.body)
        case 'verify':
          return site.verify(m.handle, m.id, m.body, m.media)
        default:
          throw new Declined('未知操作')
      }
    }
    void run()
      .then((result) => answer({ ok: true, result }))
      .catch((e) =>
        answer({
          ok: false,
          reason: describe(e),
          declined: e instanceof Declined,
          pending: e instanceof NavigationPending,
          accepted: e instanceof AcceptedWithoutId,
          code: e instanceof Declined ? e.code : undefined,
        }),
      )
    return true
  })
}
