import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check,
  CircleAlert,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Plug,
  ArrowRight,
} from 'lucide-react'
import type { Context } from '../core/rpc.ts'
import { origins } from '../extension/site-port.ts'
import { rpc, Async, Button, openPage } from './common.tsx'

export function useConnection(update: (v: Context) => void) {
  const [busy, setBusy] = useState(true)
  const seq = useRef(0)
  const check = useCallback(
    async (force = false) => {
      const key = ++seq.current
      setBusy(true)
      try {
        const result = await rpc<Context>(force ? 'ui.connect' : 'ui.probe')
        if (key === seq.current) update(result)
        return result
      } finally {
        if (key === seq.current) setBusy(false)
      }
    },
    [update],
  )
  useEffect(() => {
    let delay: ReturnType<typeof setTimeout>
    let retry: ReturnType<typeof setTimeout>
    let stopped = false
    let remaining = 3
    const run = () => {
      clearTimeout(retry)
      void check()
        .then((result) => {
          // X renders the signed-in navigation after the document load event.
          if (
            !stopped &&
            !document.hidden &&
            remaining > 0 &&
            result.connection?.phase === 'failed' &&
            /导航|个人资料/.test(result.connection.detail ?? '')
          ) {
            remaining--
            retry = setTimeout(run, 1500)
          }
        })
        .catch((e) => window.dispatchEvent(new CustomEvent('draftlane-error', { detail: e.message })))
    }
    const schedule = () => {
      clearTimeout(delay)
      if (!document.hidden) {
        remaining = 3
        delay = setTimeout(run, 350)
      }
    }
    const tab = (_: number, change: chrome.tabs.OnUpdatedInfo, t: chrome.tabs.Tab) => {
      if (t.url?.startsWith('https://x.com/') && (change.status === 'complete' || change.url)) schedule()
    }
    const active = ({ tabId }: { tabId: number }) => {
      void chrome.tabs
        .get(tabId)
        .then((t) => {
          if (t.url?.startsWith('https://x.com/')) schedule()
        })
        .catch(() => {})
    }
    run()
    window.addEventListener('focus', schedule)
    document.addEventListener('visibilitychange', schedule)
    chrome.tabs.onUpdated.addListener(tab)
    chrome.tabs.onActivated.addListener(active)
    const timer = setInterval(schedule, 120000)
    return () => {
      stopped = true
      clearTimeout(retry)
      clearInterval(timer)
      clearTimeout(delay)
      window.removeEventListener('focus', schedule)
      document.removeEventListener('visibilitychange', schedule)
      chrome.tabs.onUpdated.removeListener(tab)
      chrome.tabs.onActivated.removeListener(active)
    }
  }, [check])
  return { check, busy }
}
type Props = { state: Context; connection: ReturnType<typeof useConnection> }
export function AccountChip({ state, connection, open }: Props & { open: () => void }) {
  const phase = state.connection?.phase
  const active = state.account
  const text = active
    ? '@' + active
    : connection.busy
      ? '检测中'
      : phase === 'missing'
        ? '请打开 X'
        : phase === 'failed'
          ? state.connection?.pageHint
            ? '账号待核对'
            : '登录待确认'
          : '未授权'
  return (
    <Button
      className={'xChip ' + (active ? 'online' : (phase ?? ''))}
      onClick={open}
      title={
        phase === 'permission'
          ? '连接 X，授权并检测'
          : active
            ? 'X 已连接 · @' + active + '，查看登录状态'
            : text + '，查看登录状态'
      }
    >
      <span className="xLogo" aria-hidden>
        𝕏
      </span>
      {connection.busy ? <LoaderCircle className="spin" /> : <i />}
      {active && <span className="linked">已连接</span>}
      <b>{text}</b>
    </Button>
  )
}
export function ConnectionCard({ state, connection, resume }: Props & { resume?: () => Promise<void> }) {
  const version = chrome.runtime.getManifest().version
  const [copied, setCopied] = useState(false)
  const x = state.connection,
    ready = !!state.account,
    phase = x?.phase
  const permitted = !!phase && phase !== 'permission'
  const hasTab = ready || phase === 'failed'
  const check = async () => {
    if (!permitted && !(await chrome.permissions.request({ origins })))
      throw Error('未授予站点权限。可以继续在本地编辑。')
    const result = await connection.check(true)
    if (result.connection?.phase === 'missing') openPage('https://x.com/home')
  }
  const disconnect = async () => {
    await chrome.permissions.remove({ origins })
    await rpc('ui.disconnect')
  }
  const copyDiagnostic = async () => {
    const reason = x?.detail ?? ''
    const code = ready
      ? 'local-account-visible'
      : phase !== 'failed'
        ? (phase ?? 'waiting')
        : /不同账号|不一致/.test(reason)
          ? 'conflict'
          : /不支持/.test(reason)
            ? 'unsupported'
            : /防伪/.test(reason)
              ? 'request-guard'
              : /登录或验证/.test(reason)
                ? 'login-page'
                : /个人资料|导航/.test(reason)
                  ? 'navigation'
                  : 'tab-unavailable'
    const report = [
      'Draftlane ' + version,
      'mode=local-navigation',
      'permission=' + permitted,
      'tab=' + hasTab,
      'identity=' + code,
      'siteWrite=not-tested-by-check',
    ].join(' · ')
    await navigator.clipboard.writeText(report)
    setCopied(true)
    setTimeout(() => setCopied(false), 2500)
  }
  const status = ready
    ? '已连接 @' + state.account
    : connection.busy
      ? '正在核对 X 登录状态'
      : !permitted
        ? '连接当前 Chrome 中的 X'
        : !hasTab
          ? '等待打开 X 网页'
          : x?.pageHint
            ? '网页显示 @' + x.pageHint
            : '暂时无法确认登录账号'
  const details = ready
    ? '已识别 X 导航中的本人账号和网页请求防伪信息。保存时由 Chrome 自动携带登录会话，X 是否接受以保存回执为准。'
    : !permitted
      ? '允许访问 x.com 和图片上传站点。若当前窗口没有可用的 X 标签页，将打开 X 供你登录。'
      : !hasTab
        ? '在同一 Chrome 资料中登录 X，保留标签页。回到这里时会自动检测。'
        : x?.detail
  return (
    <section className="xCard">
      <div className={'xSummary ' + (ready ? 'ok' : '')} role="status">
        <span className="xLogo">𝕏</span>
        <div>
          <strong>{status}</strong>
          <small>
            {ready && x
              ? '上次核对 ' + new Date(x.checked).toLocaleTimeString('zh-CN') + ' · 仅存草稿'
              : x?.pageHint
                ? '仅识别到页面信息，保存已暂停'
                : '使用本机网页登录状态'}
          </small>
        </div>
      </div>
      <div className="xChecklist">
        {['站点授权', 'X 标签页', '账号核对'].map((label, i) => {
          const ok = [permitted, hasTab, ready][i]
          const error = i === 2 && phase === 'failed'
          return (
            <span key={label} className={ok ? 'pass' : error ? 'warn' : ''}>
              {ok ? <Check /> : error ? <CircleAlert /> : <i />}
              {label}
              <span className="srText">{ok ? '通过' : error ? '未通过' : '待完成'}</span>
            </span>
          )
        })}
      </div>
      <p className={phase === 'failed' ? 'errorText' : ''}>{details}</p>
      <div className="inline">
        {ready && resume && (
          <Async disabled={connection.busy} className="primary" run={resume}>
            继续检查草稿 <ArrowRight />
          </Async>
        )}
        {phase === 'missing' ? (
          <Button className="primary" onClick={() => openPage('https://x.com/home')}>
            打开 X 登录 <ExternalLink />
          </Button>
        ) : (
          <Async className={ready && resume ? '' : 'primary'} disabled={connection.busy} run={check}>
            {permitted ? <RefreshCw /> : <Plug />}
            {!permitted ? '授权并检测' : connection.busy ? '检测中…' : '重新检测'}
          </Async>
        )}
        {phase === 'failed' && (
          <Button onClick={() => openPage('https://x.com/home')}>
            打开 X 首页 <ExternalLink />
          </Button>
        )}
        {permitted && (
          <Async className="quiet" run={disconnect}>
            断开
          </Async>
        )}
      </div>
      <div className="hint">
        <ShieldCheck />
        检测仅在本机进行，不会创建草稿。请保留 X 首页。登录 Cookie 不会交给 Agent。
      </div>
      <div className="inline diagnostic">
        <small>稿屿 {version} · 本机检测</small>
        <span className="grow" />
        <button
          className="link"
          type="button"
          title="不含账号、Cookie 和稿件"
          onClick={() =>
            void copyDiagnostic().catch(() =>
              window.dispatchEvent(
                new CustomEvent('draftlane-error', { detail: '剪贴板不可用，请直接查看面板信息。' }),
              ),
            )
          }
        >
          {copied ? '已复制' : '复制诊断信息'}
        </button>
      </div>
    </section>
  )
}
