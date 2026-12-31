import { Library, openLibrary } from '../core/library.ts'
import { invalidateViewer, sessionEnabled } from './session.ts'
import { NavigationPending } from './identity.ts'
import { Queue } from '../core/sync.ts'
import { findXTab, origins, resolveSession, visibleProfile, webSite } from './site-port.ts'
import { HOST, isSynced, describe, ensure, type RequestMsg } from '../core/model.ts'
import { execute, wrap, type Connection, type Context } from '../core/rpc.ts'
import { Reassembler, frames } from '../core/framing.ts'
const notify = () => {
  void chrome.runtime.sendMessage({ event: 'draftlane-changed' }).catch(() => {})
}
const ready = (async () => {
  const lib = new Library(await openLibrary(), notify)
  const queue = new Queue(lib, webSite)
  queue.onProgress = (j) => {
    if (j.done) longPostDefaults.delete('longPosts:' + j.account)
    const pending = j.items.filter((i) => i.status === 'queued' || i.status === 'sending')
    const verified = j.items.filter((i) => isSynced(i.status)).length
    const total = j.items.length
    const live = pending[0]?.detail || '正在整理回执'
    const info = {
      id: j.id,
      done: !!j.done,
      ok: verified === total,
      text:
        '@' +
        j.account +
        ' · ' +
        (j.done
          ? verified === total
            ? '同步成功 · ' + total + ' 份'
            : '请查看同步结果 · ' + verified + ' / ' + total + ' 份成功'
          : total - pending.length + ' / ' + total + ' 份完成 · ' + live),
    }
    void chrome.runtime.sendMessage({ event: 'draftlane-job', info }).catch(() => {})
    void chrome.action.setBadgeText({ text: j.done ? '' : String(pending.length || '…') })
  }
  await queue.recover()
  void chrome.action.setBadgeText({ text: '' })
  return { lib, queue }
})()
let native: chrome.runtime.Port | undefined
let reason = '',
  nativeReady = false
const longPostDefaults = new Map<string, Promise<boolean>>()
async function context(owner: Context['owner']): Promise<Context> {
  const c = await chrome.storage.session.get(['account', 'grantUntil', 'connection', 'grantAccount'])
  const connection = c.connection as Connection | undefined
  const preferenceAccount = c.account || (connection?.phase === 'waiting' ? connection.previous : undefined)
  const key = 'longPosts:' + preferenceAccount
  const l = await chrome.storage.local.get(['agent', key])
  let longPosts = false
  if (preferenceAccount) {
    if (typeof l[key] === 'boolean') longPosts = l[key]
    else {
      if (!longPostDefaults.has(key))
        longPostDefaults.set(
          key,
          ready.then(({ lib }) => lib.hasLongPostHistory(String(preferenceAccount))),
        )
      longPosts = await longPostDefaults.get(key)!
    }
  }
  if (connection && owner === 'agent') {
    delete connection.pageHint
    delete connection.previous
  }
  return {
    owner,
    longPosts,
    sessionMode: await sessionEnabled(),
    connection,
    active: !!native && nativeReady,
    agent: l.agent === true,
    account: (c.account || undefined) as string | undefined,
    grantUntil: c.grantAccount === c.account ? (c.grantUntil as number | undefined) : undefined,
    error: reason,
  }
}
async function invoke(request: RequestMsg, owner: Context['owner']) {
  const { lib, queue } = await ready
  return execute(lib, queue, request, await context(owner))
}
function connect() {
  if (native) return
  reason = ''
  const port = chrome.runtime.connectNative(HOST)
  native = port
  nativeReady = false
  const watchdog = setTimeout(() => {
    if (native === port && !nativeReady) {
      native = undefined
      port.disconnect()
      reason = '本机桥接器未就绪，请确认安装位置后重连。'
      notify()
    }
  }, 10000)
  const incoming = new Reassembler()
  port.onMessage.addListener((msg) => {
    try {
      if (msg?.hello === 'draftlane' && msg.version === 1) {
        clearTimeout(watchdog)
        nativeReady = true
        notify()
        return
      }
      if (!nativeReady || native !== port) return
      const packet = incoming.read(msg)
      if (!packet) return
      void wrap(() => invoke(packet.value, 'agent'))
        .then((reply) => {
          if (native !== port) return
          let out
          try {
            out = frames(packet.key, reply)
          } catch {
            out = frames(packet.key, { ok: false, error: '返回数据太大，请缩小范围' })
          }
          for (const f of out) port.postMessage(f)
        })
        .catch(() => {})
    } catch {
      port.disconnect()
      if (native === port) {
        native = undefined
        reason = '通信格式错误，连接已断开。'
        notify()
      }
    }
  })
  port.onDisconnect.addListener(() => {
    clearTimeout(watchdog)
    const error = chrome.runtime.lastError?.message
    if (port === native) {
      native = undefined
      reason = error
        ? '未找到本机桥接器或已被其他浏览器资料占用。完成安装后点重新连接。'
        : '本机桥接器已断开。'
      void chrome.storage.session.remove('grantUntil').then(notify)
    }
  })
}
// Only the signed-in navigation and request guard together allow a connection. A host grant
// or an open tab alone never enables writing. Coalesce probes from multiple views.
let probing: Promise<void> | undefined
let generation = 0
let currentTab: number | undefined
async function saveConnection(epoch: number, connection: Connection, account?: string) {
  const old = await context('workbench')
  if (epoch !== generation) return
  // A missing navigation never authorizes a write. Keep the original grant
  // dormant for at most 30s, only for the same re-verified handle. Its
  // expiration is never extended, including across service worker restarts.
  const waiting = old.connection?.phase === 'waiting' ? old.connection : undefined
  const previous = old.account ?? waiting?.previous
  const since = waiting?.waitingSince ?? Date.now()
  if (connection.phase === 'waiting') {
    connection.waitingSince = since
    connection.previous = previous
  }
  const target = connection.phase === 'waiting' ? previous : account
  const revoke =
    !target ||
    previous !== target ||
    Date.now() - since >= 30000 ||
    (!!connection.pageHint && connection.pageHint.toLowerCase() !== previous)

  await chrome.storage.session.set({
    account: account ?? null,
    connection,
    ...(revoke ? { grantUntil: 0, grantAccount: null } : {}),
  })
  notify()
}
async function forgetConnection() {
  currentTab = undefined
  probing = undefined
  await saveConnection(++generation, { phase: 'permission', checked: Date.now() })
}
async function checkConnection(epoch: number, force: boolean) {
  if (!(await chrome.permissions.contains({ origins }))) {
    return saveConnection(epoch, { phase: 'permission', checked: Date.now() })
  }
  const tab = await findXTab()
  if (epoch !== generation) return
  const sameTab = currentTab === tab?.id
  currentTab = tab?.id
  if (!tab && !(await sessionEnabled()))
    return saveConnection(epoch, { phase: 'missing', checked: Date.now() })
  const old = (await context('workbench')).connection
  // Opening a matching tab can happen immediately after a background-only
  // check. Never reuse the previous media route across that transition.
  if (
    !force &&
    sameTab &&
    old?.phase === 'ready' &&
    (old.mediaRoute === 'page') === !!tab &&
    Date.now() - old.checked < 300
  )
    return
  try {
    const session = await resolveSession(force)
    if (epoch !== generation) return
    currentTab = session.id
    await saveConnection(
      epoch,
      {
        phase: 'ready',
        via: session.via,
        mediaRoute: session.id != null ? 'page' : 'background',
        checked: Date.now(),
      },
      session.handle,
    )
  } catch (e) {
    const pageHint =
      tab?.id != null && epoch === generation
        ? await visibleProfile(tab.id).catch(() => undefined)
        : undefined
    await saveConnection(epoch, {
      phase: e instanceof NavigationPending ? 'waiting' : 'failed',
      checked: Date.now(),
      detail: describe(e),
      pageHint,
    })
  }
}
function probe(force = false) {
  if (probing) return probing
  const epoch = ++generation
  probing = checkConnection(epoch, force).finally(() => {
    if (epoch === generation) probing = undefined
  })
  return probing
}
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let lastRecovery = 0
function stopSession() {
  clearTimeout(refreshTimer)
  invalidateViewer()
  generation++
  probing = undefined
}
async function sessionChanged() {
  if (!(await sessionEnabled())) return
  stopSession()
  const epoch = generation
  await saveConnection(epoch, {
    phase: 'failed',
    checked: Date.now(),
    detail: '浏览器会话发生变化，正在重新核对 X 账号。',
  })
  if (epoch !== generation) return
  // Coalesce cookie rotation and bound automatic probes when a server
  // changes the guard as part of a read-only response.
  refreshTimer = setTimeout(
    () => {
      if (epoch !== generation) return
      lastRecovery = Date.now()
      void probe(true).catch(() => {})
    },
    Math.max(500, lastRecovery + 5000 - Date.now()),
  )
}
function cookieChanged({ cookie }: chrome.cookies.CookieChangeInfo) {
  if (
    cookie.partitionKey ||
    !['x.com', '.x.com'].includes(cookie.domain) ||
    !['twid', 'ct0'].includes(cookie.name)
  )
    return
  invalidateViewer()
  void sessionChanged().catch(() => {})
}
function watchSession() {
  const events = chrome.cookies?.onChanged
  if (events && !events.hasListener(cookieChanged)) events.addListener(cookieChanged)
}
watchSession()
chrome.permissions.onAdded.addListener((p) => {
  if (p.permissions?.includes('cookies')) watchSession()
})
chrome.permissions.onRemoved.addListener((p) => {
  const hosts = p.origins?.some((o) => origins.includes(o))
  if (!hosts && !p.permissions?.includes('cookies')) return
  stopSession()
  void chrome.storage.local
    .remove('sessionMode')
    .then(async () => {
      await forgetConnection()
      if (!hosts) await probe(true)
    })
    .catch(() => {})
})
function lostTab(id: number) {
  if (id !== currentTab) return
  currentTab = undefined
  probing = undefined
  ++generation
  void probe(true)
}
chrome.tabs.onRemoved.addListener(lostTab)
// Also recover when the side panel has closed. A page signal can only
// request a read-only recheck, never set identity or grant permissions.
async function recheckNavigation() {
  if (probing) await probing
  const { connection } = await chrome.storage.session.get('connection')
  const current = connection as Connection | undefined
  if (current?.phase === 'waiting') await probe(true)
  else if (current?.via === 'viewer' && current.mediaRoute === 'background') await probe(false)
}
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.status === 'complete' && tab.url?.startsWith('https://x.com/'))
    void recheckNavigation().catch(() => {})
  if (change.discarded || (change.url && !change.url.startsWith('https://x.com/'))) lostTab(id)
})
async function preferences(m: RequestMsg) {
  const p = m.params ?? {}
  if (m.method === 'ui.connect' || m.method === 'ui.probe') {
    // A manual check must observe the tab that was open at the time of the
    // click, even if a navigation event already started an older probe.
    if (m.method === 'ui.connect' && probing) await probing
    await probe(m.method === 'ui.connect')
    return context('workbench')
  } else if (m.method === 'ui.sessionMode') {
    ensure(typeof p.enabled === 'boolean', '会话设置无效。')
    if (p.enabled)
      ensure(
        await chrome.permissions.contains({ permissions: ['cookies'], origins }),
        '请先允许 X 站点和可选 Cookie 权限。',
      )
    stopSession()
    await chrome.storage.local.set({ sessionMode: p.enabled })
    await chrome.storage.session.remove(['grantUntil', 'grantAccount'])
    if (p.enabled) watchSession()
    await probe(true)
  } else if (m.method === 'ui.disconnect') {
    stopSession()
    await chrome.storage.local.remove('sessionMode')
    await forgetConnection()
  } else if (m.method === 'ui.agent') {
    const on = p.enabled === true
    await chrome.storage.local.set({ agent: on })
    await chrome.storage.session.remove('grantUntil')
    if (on) connect()
    else {
      const old = native
      native = undefined
      reason = ''
      old?.disconnect()
    }
  } else if (m.method === 'ui.longPosts') {
    const c = await context('workbench')
    ensure(c.account && c.account === p.account && typeof p.enabled === 'boolean', '请先核对当前 X 账号。')
    await chrome.storage.local.set({ ['longPosts:' + c.account]: p.enabled })
  } else if (m.method === 'ui.grant') {
    const c = await context('workbench')
    if (p.enabled) {
      ensure(c.account && c.active, '请先连接 Agent 和 X 账号。')
      ensure(
        c.account === p.account && c.account === (await webSite.account()),
        'X 账号已变化，请重新确认。',
      )
      await chrome.storage.session.set({ grantAccount: c.account, grantUntil: Date.now() + 15 * 60 * 1000 })
    } else await chrome.storage.session.remove('grantUntil')
  } else throw new Error('未知设置。')
  notify()
  return context('workbench')
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (
    sender.id === chrome.runtime.id &&
    sender.tab &&
    sender.frameId === 0 &&
    sender.url?.startsWith('https://x.com/') &&
    m?.channel === 'draftlane-nav-ready'
  ) {
    void recheckNavigation().then(
      () => reply(true),
      () => reply(false),
    )
    return true
  }
  if (
    sender.id !== chrome.runtime.id ||
    !sender.url?.startsWith(chrome.runtime.getURL('')) ||
    m?.channel !== 'draftlane-ui'
  )
    return
  void wrap(() => (m.method.startsWith('ui.') ? preferences(m) : invoke(m, 'workbench'))).then(reply)
  return true
})
// Let Chrome toggle its window-wide side panel without navigating away from X.
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
chrome.runtime.onStartup.addListener(() => {
  void ready
})
void chrome.storage.local.get('agent').then((x) => {
  if (x.agent === true) connect()
})
