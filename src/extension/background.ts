import { Library, openLibrary } from '../core/library.ts'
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
async function context(owner: Context['owner']): Promise<Context> {
  const c = await chrome.storage.session.get(['account', 'grantUntil', 'connection', 'grantAccount'])
  const l = await chrome.storage.local.get('agent')
  const connection = c.connection as Connection | undefined
  if (connection && owner === 'agent') delete connection.pageHint
  return {
    owner,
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
        ? '未找到本机桥接器或已被其他 Chrome 资料占用。完成安装后点重新连接。'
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
  const revoke = !account || old.account !== account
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
  currentTab = tab?.id
  if (!tab) return saveConnection(epoch, { phase: 'missing', checked: Date.now() })
  const old = (await context('workbench')).connection
  if (!force && old && old.phase === 'ready' && Date.now() - old.checked < 300) return
  try {
    const session = await resolveSession()
    if (epoch !== generation) return
    currentTab = session.id
    await saveConnection(epoch, { phase: 'ready', checked: Date.now() }, session.handle)
  } catch (e) {
    const pageHint =
      tab.id != null && epoch === generation
        ? await visibleProfile(tab.id).catch(() => undefined)
        : undefined
    await saveConnection(epoch, { phase: 'failed', checked: Date.now(), detail: describe(e), pageHint })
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
chrome.permissions.onRemoved.addListener((p) => {
  if (p.origins?.some((o) => origins.includes(o))) void forgetConnection()
})
function lostTab(id: number) {
  if (id !== currentTab) return
  currentTab = undefined
  probing = undefined
  ++generation
  void probe(true)
}
chrome.tabs.onRemoved.addListener(lostTab)
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.discarded || (change.url && !change.url.startsWith('https://x.com/'))) lostTab(id)
})
async function preferences(m: RequestMsg) {
  const p = m.params ?? {}
  if (m.method === 'ui.connect' || m.method === 'ui.probe') {
    await probe(m.method === 'ui.connect')
    return context('workbench')
  } else if (m.method === 'ui.disconnect') {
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
