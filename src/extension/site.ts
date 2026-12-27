import { readIdentity } from './identity.ts'
import { createWebSite } from './x-api.ts'
import { Declined } from '../core/sync.ts'
import { describe } from '../core/model.ts'

// Runs only on demand, in Chrome's isolated world. No page messages are accepted.
// A named anti-CSRF token stays in this context. Login cookies are never read or forwarded.
const scope = globalThis as typeof globalThis & { __draftlaneSite14?: boolean }
if (location.origin === 'https://x.com' && self === top && !scope.__draftlaneSite14) {
  scope.__draftlaneSite14 = true
  const site = createWebSite(
    (url, options) => fetch(url, options),
    async () => {
      if (!globalThis.cookieStore) throw new Declined('浏览器不支持安全会话检查，请更新 Chrome。')
      return (await cookieStore.get('ct0'))?.value
    },
    readIdentity,
  )
  chrome.runtime.onMessage.addListener((m, sender, answer) => {
    if (sender.id !== chrome.runtime.id || sender.tab || m?.channel !== 'draftlane-site') return
    async function run() {
      switch (m.method) {
        case 'ready':
          return chrome.runtime.getManifest().version
        case 'account':
          return site.account()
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
      .catch((e) => answer({ ok: false, reason: describe(e), declined: e instanceof Declined }))
    return true
  })
}
