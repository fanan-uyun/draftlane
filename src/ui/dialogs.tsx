import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  CloudUpload,
  FileUp,
  FolderOpen,
  CheckCircle2,
  LoaderCircle,
  CircleAlert,
  CircleCheck,
  Plug,
  Unplug,
} from 'lucide-react'
import {
  type Input,
  type Kind,
  type Report,
  isSynced,
  describe,
  ensure,
  MAX_TRANSFER,
} from '../core/model.ts'
import { fromFiles, importable } from '../core/files.ts'
import { analyze } from '../core/analyze.ts'
import { checkMedia, type Job, wasSkipped, mediaDenied, pastRestriction } from '../core/library.ts'
import type { Context } from '../core/rpc.ts'
import type { Plan } from '../core/sync.ts'
import { ConnectionCard, type useConnection } from './connection.tsx'
import {
  Async,
  Button,
  CheckList,
  kindName,
  KindIcon,
  Modal,
  openPage,
  rpc,
  Tag,
  when,
  shortTime,
} from './common.tsx'
import { PreviewBody } from './preview.tsx'

export async function readGroup(files: File[]) {
  const group = new Map<string, Uint8Array>()
  let size = 0
  for (const file of files) {
    const path = file.webkitRelativePath || file.name
    if (path.split('/').some((p) => p.startsWith('.')) || (!importable.test(path) && !/\.zip$/i.test(path)))
      continue
    size += file.size
    ensure(size <= MAX_TRANSFER, '所选文件太大，请按每批 44 MiB 拆分。')
    ensure(!group.has(path), '同名文件冲突，请改为导入文件夹。')
    group.set(path, new Uint8Array(await file.arrayBuffer()))
  }
  return fromFiles(group)
}
type Entry = { input: Input; r: Report; enabled: boolean }
async function entry(input: Input, enabled = true, longPosts = false) {
  const r = analyze(input, longPosts)
  await checkMedia(input, r)
  return { input, r, enabled }
}
export function ImportDialog({
  initial,
  longPosts,
  close,
  done,
}: {
  initial: File[]
  longPosts?: boolean
  close: () => void
  done: (id: string, message: string) => Promise<void>
}) {
  const [rows, set] = useState<Entry[]>([]),
    [selected, select] = useState(0)
  const [error, fail] = useState(''),
    [pending, wait] = useState(false),
    [view, preview] = useState(false)
  const file = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null)
  async function load(files: File[]) {
    if (!files.length) return
    wait(true)
    fail('')
    preview(false)
    try {
      const list = await readGroup(files)
      const entries = []
      for (const input of list) entries.push(await entry(input, true, longPosts))
      set(entries)
      select(0)
    } catch (e) {
      fail(describe(e))
      set([])
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    folder.current?.setAttribute('webkitdirectory', '')
    void load(initial)
  }, [])
  const active = rows[selected],
    chosen = rows.filter((r) => r.enabled),
    bad = chosen.filter((r) => r.r.errors).length
  const accept = async () => {
    fail('')
    try {
      const res = await rpc('draft.import', { items: chosen.map((r) => r.input) })
      await done(
        res.items[0].draft.id,
        '导入 ' + res.added + ' 份' + (res.skipped ? '，跳过 ' + res.skipped + ' 份重复稿' : ''),
      )
    } catch (e) {
      fail(describe(e))
    }
  }
  function pick(e: React.ChangeEvent<HTMLInputElement>) {
    void load(Array.from(e.target.files ?? []))
    e.target.value = ''
  }
  return (
    <Modal
      title="导入文稿"
      close={close}
      wide={!!rows.length}
      footer={
        <>
          <span className="grow meta">
            {rows.length
              ? '已选 ' + chosen.length + ' 份' + (bad ? ' · ' + bad + ' 份仅可暂存' : '')
              : '只写入本地库'}
          </span>
          <Button onClick={close}>取消</Button>
          <Async disabled={!chosen.length || pending} className="primary" run={accept}>
            导入本地库
          </Async>
        </>
      }
    >
      <input
        ref={file}
        type="file"
        hidden
        multiple
        accept=".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.zip"
        aria-label="选择导入文件"
        onChange={pick}
      />
      <input ref={folder} type="file" hidden multiple aria-label="选择导入目录" onChange={pick} />
      <div
        className={rows.length ? 'inline' : 'dropArea'}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void load([...e.dataTransfer.files])
        }}
        onDragOver={(e) => e.preventDefault()}
      >
        {!rows.length && (
          <>
            <FileUp size={32} />
            <b>{pending ? '检查文稿与素材中…' : '拖入 Markdown、TXT 或 ZIP'}</b>
            <small>有图片的文章，推荐选择包含文稿与图片的文件夹。</small>
          </>
        )}
        <div className="inline">
          <Button disabled={pending} onClick={() => file.current?.click()}>
            <FileUp />
            {rows.length ? '重新选择' : '选择文件'}
          </Button>
          <Button disabled={pending} onClick={() => folder.current?.click()}>
            <FolderOpen />
            选择文件夹
          </Button>
        </div>
      </div>
      {error && (
        <p className="errorText" role="alert">
          {error}
        </p>
      )}
      {active ? (
        <div className="importGrid">
          <div className="importRows scroll">
            {rows.map(({ r, enabled }, i) => (
              <div key={i} className={'importRow ' + (selected === i ? 'chosen' : '')}>
                <input
                  type="checkbox"
                  aria-label={'导入第 ' + (i + 1) + ' 份'}
                  checked={enabled}
                  onChange={() => set(rows.map((x, k) => (k === i ? { ...x, enabled: !enabled } : x)))}
                />
                <button onClick={() => select(i)}>
                  <b>{r.title || '未命名' + kindName(r.kind)}</b>
                  <small>
                    {kindName(r.kind)} ·{' '}
                    {r.errors ? r.errors + ' 错误' : r.warnings ? r.warnings + ' 提示' : '检查通过'}
                  </small>
                </button>
              </div>
            ))}
          </div>
          <div className="importDetail scroll">
            <div className="inline">
              <select
                aria-label="导入类型"
                value={active.input.kind}
                disabled={pending}
                onChange={async (e) => {
                  wait(true)
                  try {
                    const updated = await entry(
                      { ...active.input, kind: e.target.value as Kind },
                      active.enabled,
                      longPosts,
                    )
                    set(rows.map((x, i) => (i === selected ? updated : x)))
                  } catch (e) {
                    fail(describe(e))
                  } finally {
                    wait(false)
                  }
                }}
              >
                <option value="article">文章</option>
                <option value="post">帖子</option>
              </select>
              <div className="grow" />
              <button className="link" onClick={() => preview(!view)}>
                {view ? '返回检查' : '查看预览'}
                <ChevronRight />
              </button>
            </div>
            {view ? (
              <div className="insetPreview">
                <PreviewBody doc={active.input} r={active.r} />
              </div>
            ) : (
              <>
                <h3>{active.r.title || '未命名'}</h3>
                <p className="meta">
                  {active.r.kind === 'article'
                    ? active.r.blocks.length + ' 个区块 · ' + (active.r.cover ? '已选封面' : '无封面')
                    : active.r.weight + ' / ' + active.r.postLimit + ' 加权字符'}{' '}
                  · {active.r.media.length} 张正文图
                </p>
                <CheckList report={active.r} />
              </>
            )}
          </div>
        </div>
      ) : (
        <p className="subtle">
          默认把 .md 识别为文章，把 .txt 和 .post.md
          识别为帖子。导入前可逐份改类型、核对显示效果。相同内容默认跳过。
        </p>
      )}
    </Modal>
  )
}
export function Access({
  state,
  close,
  tab,
  connection,
  resume,
}: {
  state: Context
  close: () => void
  tab: 'x' | 'agent'
  connection: ReturnType<typeof useConnection>
  resume?: () => Promise<void>
}) {
  const [error, fail] = useState('')
  const active = state.active,
    grant = (state.grantUntil ?? 0) > Date.now()
  const [page, set] = useState(tab)
  async function attempt(fn: () => Promise<unknown>) {
    fail('')
    try {
      await fn()
    } catch (e) {
      fail(describe(e))
    }
  }
  return (
    <Modal
      title={resume && page === 'x' ? '保存前请确认 X 账号' : '连接设置'}
      close={close}
      footer={
        <Button className={resume ? '' : 'primary'} onClick={close}>
          {resume ? '取消保存' : '完成'}
        </Button>
      }
    >
      <div className="modes connectModes">
        <button
          aria-pressed={page === 'x'}
          onClick={() => {
            set('x')
            fail('')
          }}
        >
          X 网页
        </button>
        <button
          aria-pressed={page === 'agent'}
          onClick={() => {
            set('agent')
            fail('')
          }}
        >
          Agent
        </button>
      </div>
      {page === 'x' ? (
        <ConnectionCard state={state} connection={connection} resume={resume} />
      ) : (
        <>
          <h3>{active ? '已连接本机桥接器' : '连接 Codex 或其他本机 Agent'}</h3>
          <p>任选 MCP 或命令行。先在下载包目录运行下方安装命令，安装后保持浏览器运行。</p>
          <pre className="command">node agent/draftlane.cjs install</pre>
          <p className="subtle">
            开启后，本机当前用户的进程可读写本资料中的全部本地草稿。断开即停止接受新请求，不开放网络端口。
          </p>
          <div className="inline">
            <Async
              className={active ? '' : 'primary'}
              run={() => attempt(() => rpc('ui.agent', { enabled: !active }))}
            >
              {active ? <Unplug /> : <Plug />}
              {active ? '断开 Agent' : state.agent ? '重新连接' : '开启本机连接'}
            </Async>
            {!active && state.agent && (
              <Async run={() => attempt(() => rpc('ui.agent', { enabled: false }))}>关闭连接</Async>
            )}
          </div>
          {state.error && <div className="errorText">{state.error}</div>}
          <div className="divider" />
          <h3>Agent 写入 X 草稿</h3>
          <p>
            {grant
              ? '已允许 @' + state.account + '，到 ' + shortTime(state.grantUntil!) + ' 截止。'
              : '默认关闭。开启后，Agent 可以在 15 分钟内提交通过预检的批次。'}
            在途任务请到同步记录中停止。
          </p>
          <Async
            disabled={!active || !state.account}
            run={() => attempt(() => rpc('ui.grant', { account: state.account, enabled: !grant }))}
          >
            {grant ? '撤销授权' : state.account ? '允许 @' + state.account + ' 15 分钟' : '请先连接 X'}
          </Async>
        </>
      )}
      {error && (
        <p className="errorText" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
export function PlanDialog({
  plan,
  close,
  run,
  pageAccount,
}: {
  plan: Plan
  close: () => void
  run: (v: boolean, continueAccepted: boolean) => Promise<void>
  pageAccount?: string
}) {
  const [ack, set] = useState(false)
  const [continueAccepted, setContinue] = useState(false)
  const pageMissing = plan.mediaReview && pageAccount !== plan.account
  return (
    <Modal
      title={'同步到 @' + plan.account + ' 的 X 草稿'}
      close={close}
      footer={
        <>
          <Button onClick={close}>返回</Button>
          <Async
            className="primary"
            disabled={pageMissing || !plan.ready || (!!plan.warnings && !ack)}
            run={() => run(ack, continueAccepted)}
          >
            <CloudUpload />
            保存 {plan.rows.length} 份草稿
          </Async>
        </>
      }
    >
      {plan.mediaReview ? (
        <p className={pageMissing ? 'errorText' : 'hint'} role="status">
          {pageMissing
            ? '原账号的 X 页面已断开。请保留该账号的 X 首页，再重新检查本稿。'
            : '只检查了这份稿件，尚未上传。点击保存后，图片将通过 @' +
              plan.account +
              ' 的 X 页面上传，仅保存到草稿箱。'}
        </p>
      ) : (
        <>
          {plan.resumeJob && <p className="hint">仅继续上次未提交的稿件。已发起建稿的内容不会重发。</p>}
          <p className="subtle">按顺序新建，仅保存在 X 草稿箱。请求被拒、连接中断或回读不匹配时停止。</p>
        </>
      )}
      {plan.ready && plan.rows.slice(0, -1).some((row) => row.kind === 'post') && (
        <label className="agree preference">
          <input
            type="checkbox"
            checked={continueAccepted}
            onChange={(e) => setContinue(e.target.checked)}
          />
          X 已受理帖子但缺少编号时，保留待确认，继续下一份
        </label>
      )}
      {plan.rows.map((row) => (
        <div className="planRow" key={row.id}>
          <div className="inline">
            <KindIcon kind={row.kind} />
            <b>{row.name}</b>
          </div>
          <small>
            {kindName(row.kind)} · {row.check.blockCount} 个区块 · {row.check.media.length} 张图
            {row.kind === 'post' ? ' · 加权 ' + row.check.weight : ''}
          </small>
          {row.reason && <div className="errorText">{row.reason}</div>}
          <CheckList report={row.check} />
        </div>
      ))}
      {plan.ready && plan.warnings > 0 && (
        <label className="agree">
          <input type="checkbox" checked={ack} onChange={(e) => set(e.target.checked)} />
          我已检查并接受以上 {plan.warnings} 项提示
        </label>
      )}
      {!plan.ready && <div className="errorText">请修复或取消选择有问题的稿件，重新检查批次。</div>}
    </Modal>
  )
}
function pending(row: Job['items'][number]) {
  return row.status === 'sending' || row.status === 'queued'
}
function blockedPost(row: Job['items'][number]) {
  if (row.kind !== 'post' || row.remote) return
  if (row.status === 'error') return row.blockedCode
  if (row.status === 'uncertain') return pastRestriction([row, ...(row.steps ?? []).slice().reverse()])
}
function PostRecovery({ id, job }: { id: string; job: Job }) {
  const [result, setResult] = useState<{ text: string; weight: number; media: number; copied: boolean }>()
  const [error, setError] = useState('')
  async function copy() {
    setError('')
    setResult(undefined)
    try {
      const post = await rpc<{ text: string; weight: number; media: number }>('local.recoveryText', {
        id,
        job: job.id,
      })
      try {
        await navigator.clipboard.writeText(post.text)
        setResult({ ...post, copied: true })
      } catch {
        setResult({ ...post, copied: false })
      }
    } catch (e) {
      setError(describe(e))
    }
  }
  return (
    <div className="postRecovery">
      <b>在 X 手动存草稿</b>
      <p>
        先核对 @{job.account} 的草稿箱和账号提示。确认没有同文后，可复制正文，粘贴到 X
        写帖页，关闭编辑框并选择「保存」。
      </p>
      <Async className="primary" run={copy}>
        复制帖子正文
      </Async>
      {error && (
        <p role="alert" className="errorText">
          {error}
        </p>
      )}
      {result && (
        <>
          <p role="status">
            {result.copied ? '已复制正文' : '请手动复制下方正文'} · {result.weight} 加权字符。
            {result.media > 0 && '请另行添加 ' + result.media + ' 张图片。'}
          </p>
          {!result.copied && (
            <textarea
              readOnly
              aria-label="待复制的帖子正文"
              value={result.text}
              onFocus={(e) => e.target.select()}
            />
          )}
          <Button onClick={() => openPage('https://x.com/compose/post')}>
            打开 X 写帖页 <ArrowUpRight />
          </Button>
          <p>确认 X 草稿箱中已有完整内容后，再点「手动确认」。</p>
        </>
      )}
    </div>
  )
}
function outcome(j: Job) {
  const n = j.items.length
  const verified = j.items.filter((r) => isSynced(r.status)).length
  const created = j.items.filter((r) => r.remote || isSynced(r.status)).length
  const uncertain = j.items.filter((r) => r.status === 'uncertain').length
  const skipped = j.items.filter(wasSkipped).length
  const finished = j.items.filter((r) => !pending(r)).length
  const limited = j.items.find((row) => blockedPost(row) === 344)
  const title = !j.done
    ? '正在保存到 X 草稿'
    : limited && !created
      ? limited.status === 'uncertain'
        ? limited.lastCheck?.state === 'missing' && limited.lastCheck.checkedCount
          ? 'X 写入受限（344），未找到匹配'
          : 'X 写入受限（344），待核对'
        : 'X 写入受限（344），未建稿'
      : !created && !uncertain && j.items.some(mediaDenied)
        ? '图片上传被拒绝（403）'
        : n === 1 && blockedPost(j.items[0])
          ? j.items[0].status === 'error'
            ? 'X 拒绝建稿（226）'
            : 'X 返回 226，需核对'
          : verified === n
            ? '同步成功'
            : uncertain
              ? '等待确认，暂勿重发'
              : created > verified
                ? '已建稿，仍需核对'
                : verified
                  ? '部分同步成功'
                  : j.cancelled && !j.items.some((r) => r.status === 'error')
                    ? '同步已停止'
                    : j.items.every((r) => r.status === 'local')
                      ? '本批次未建稿'
                      : '未能保存到 X'
  const summary = !j.done
    ? '已处理 ' + finished + ' / ' + n + ' 份'
    : verified === n
      ? n + ' 份草稿'
      : [
          verified && '成功 ' + verified + ' 份',
          created > verified && '已建稿待核对 ' + (created - verified) + ' 份',
          uncertain && '待确认 ' + uncertain + ' 份',
          skipped && '未提交 ' + skipped + ' 份',
          n > created + uncertain + skipped && '未建稿 ' + (n - created - uncertain - skipped) + ' 份',
        ]
          .filter(Boolean)
          .join(' · ')
  return (
    <div
      className={'syncOverview ' + (!j.done ? 'working' : verified === n ? 'complete' : 'attention')}
      role="status"
    >
      <div className="syncHero">
        {!j.done ? <LoaderCircle className="spin" /> : verified === n ? <CheckCircle2 /> : <CircleAlert />}
        <div>
          <strong>{title}</strong>
          <small>
            @{j.account} · {summary}
          </small>
        </div>
      </div>
      {!j.done && (
        <>
          <progress aria-label="已处理稿件数" max={n} value={finished || undefined} />
          <small>关闭面板后仍会继续，可在同步记录查看</small>
        </>
      )}
    </div>
  )
}
type Resume = (jobId: string, mediaId?: string) => Promise<void>
function JobRow({
  row,
  expanded,
  job,
  pageAccount,
  resume,
}: {
  row: Job['items'][number]
  expanded: boolean
  job: Job
  pageAccount?: string
  resume: Resume
}) {
  const [issue, setIssue] = useState('')
  const [checking, setChecking] = useState(false)
  const [manual, setManual] = useState(false)
  const [choice, setChoice] = useState<'saved' | 'missing'>()
  const check = async (outcome?: 'saved' | 'missing') => {
    setIssue('')
    setChecking(true)
    try {
      const d = await rpc('draft.get', { id: row.id })
      const ref = { id: row.id, version: d.version, job: job.id }
      const h = outcome
        ? await rpc('local.resolve', { ...ref, account: job.account, outcome, confirmed: true })
        : await rpc('sync.verify', ref)
      if (h.status === 'uncertain') setIssue(h.message)
    } catch (e) {
      setIssue(describe(e))
    } finally {
      setChecking(false)
    }
  }
  const article = row.kind === 'article' || row.remote?.url.includes('/articles/')
  const done = isSynced(row.status)
  const blocked = blockedPost(row)
  const denied = mediaDenied(row)
  const pageReady = pageAccount === job.account
  const failure =
    denied && row.detail.startsWith('X 拒绝访问 (403)')
      ? 'X 拒绝图片上传（403）。旧记录未注明具体上传阶段。'
      : row.detail
  const skipped = wasSkipped(row)
  const unsent = '本批次未发起建稿，原稿已保留在本地。'
  const url =
    row.remote?.url ||
    (blocked || row.status === 'uncertain' || row.status === 'present' || row.status === 'confirmed'
      ? article
        ? 'https://x.com/compose/articles'
        : 'https://x.com/compose/post/unsent/drafts'
      : '')
  return (
    <div className="jobRow">
      <div className="inline">
        {skipped ? (
          <span className="status partial">未提交</span>
        ) : (
          (!done || job.items.length > 1) && <Tag status={row.status} />
        )}
        <b>{row.name}</b>
      </div>
      {blocked && row.status === 'uncertain' && (
        <p className="warn">
          {blocked === 344
            ? (row.sentMedia?.length ? '图片已上传。' : '') +
              'X 在建稿时返回 344，未取得草稿编号。请先核对草稿箱，暂勿重发。'
            : 'X 可能拦截了自动化请求。当前记录无法确认是否建稿，请先核对草稿箱。'}
        </p>
      )}
      {blocked === 344 && row.status === 'uncertain' && !pastRestriction([row]) && !issue && (
        <p>{row.detail}</p>
      )}
      {!done && !blocked && (!expanded || !row.steps?.length) && (
        <p className={pending(row) ? 'now' : ''}>{skipped ? unsent : failure}</p>
      )}
      {row.laterSaved && (
        <p className="now">
          <CircleCheck size={14} aria-hidden />{' '}
          {row.laterSaved === 'confirmed' ? '后续批次已手动确认保存' : '后续批次已同步成功'}，无需重发。
        </p>
      )}
      {expanded && !!row.steps?.length && (
        <details open={pending(row) || (!done && !blocked && !skipped)} className="track">
          <summary>同步步骤 · {row.steps.length}</summary>
          {row.steps.map((s, i) => {
            const last = i === row.steps!.length - 1
            const interrupted =
              (last && skipped) ||
              s.status === 'uncertain' ||
              s.status === 'error' ||
              s.status === 'partial' ||
              (!pending(row) &&
                !done &&
                row.status !== 'local' &&
                (last || (i === row.steps!.length - 2 && i > 0)))
            const detail =
              denied && i === row.steps!.length - 2
                ? s.detail.replace('正在上传图片', '未完成上传')
                : last || interrupted
                  ? s.detail
                  : s.detail
                      .replace('正在上传图片', '已上传图片')
                      .replace('正在创建 X 草稿', row.remote ? '已创建 X 草稿' : '已发起建稿，未取得编号')
                      .replace('正在设置封面', '已设置封面')
                      .replace('正在回读', '已完成回读')
            return (
              <div key={i} className={interrupted ? 'warn' : ''}>
                <time>{new Date(s.at).toLocaleTimeString('zh-CN')}</time>
                {last && pending(row) ? (
                  <LoaderCircle className="spin" />
                ) : interrupted ? (
                  <CircleAlert />
                ) : (
                  <CircleCheck />
                )}
                <span>
                  {last && skipped
                    ? unsent
                    : last && denied
                      ? failure
                      : detail.replace(
                          /^X 返回协议错误 344。请检查网页接口兼容性。/,
                          'X 在建稿时返回 344，写入受限。',
                        )}
                </span>
              </div>
            )
          })}
        </details>
      )}
      {denied && expanded && !row.laterSaved && (
        <div className="postRecovery">
          <b>
            {row.mediaRoute === 'page'
              ? 'X 页面上传'
              : row.mediaRoute === 'background'
                ? '扩展后台上传'
                : '上传图片时中止'}{' '}
            · 未发起建稿
          </b>
          {row.canReviewMedia ? (
            <>
              {row.mediaRoute === 'page' && <p>请先在 X 查看账号提示，并确认网页能正常添加图片。</p>}
              {pageReady ? (
                <>
                  <p>已核对 @{job.account} 的 X 页面。检查只针对这份稿件，不会上传图片或建稿。</p>
                  <Async className="primary" run={() => resume(job.id, row.id)}>
                    重新检查本稿
                  </Async>
                </>
              ) : (
                <>
                  <p>请在当前浏览器保留 @{job.account} 的 X 首页，核对账号后可重新检查本稿。</p>
                  <Button onClick={() => openPage('https://x.com/home')}>
                    打开 X 首页 <ArrowUpRight />
                  </Button>
                </>
              )}
            </>
          ) : (
            <p>该稿已有后续处理或已变更，请以草稿库的当前状态为准。</p>
          )}
        </div>
      )}
      {expanded && !!row.warnings?.length && (
        <details className="track">
          <summary>格式提示 · {row.warnings.length}</summary>
          {row.warnings.map((msg, i) => (
            <p key={i}>{msg}</p>
          ))}
        </details>
      )}
      {!!job.done &&
        !manual &&
        ((row.status === 'uncertain' && !article) ||
          row.status === 'partial' ||
          row.status === 'saved') && (
          <>
            {!blocked && <p>只读核对，不会重发。若未找到，请打开 X 草稿箱并保留页面，再次核对。</p>}
            <Button className="primary" disabled={checking} onClick={() => void check()}>
              {checking ? '正在核对…' : row.remote ? '重新回读' : '核对 X 草稿箱'}
            </Button>
          </>
        )}
      {blocked && row.status === 'error' && <p className="warn">{row.detail}</p>}
      {!!job.done && (row.status === 'uncertain' || blocked) && !manual && (
        <Button
          disabled={checking}
          onClick={() => {
            setIssue('')
            setManual(true)
          }}
        >
          手动确认
        </Button>
      )}
      {row.remote && <small className="receipt">X 草稿编号 {row.remote.id}</small>}
      {row.status === 'confirmed' && <small className="receipt">手动确认 · 无编号</small>}
      {!!job.done && done && !row.remote && row.kind === 'post' && (
        <Button disabled={checking} onClick={() => void check()}>
          {checking ? '正在补查…' : '补查编号'}
        </Button>
      )}
      {url && !pending(row) && (
        <Button className={expanded && done ? 'primary' : 'quiet'} onClick={() => openPage(url)}>
          {article && row.remote ? '打开 X 文章草稿' : article ? '核对 X 文章列表' : '打开 X 帖子草稿箱'}{' '}
          <ArrowUpRight />
        </Button>
      )}
      {!!job.done && blocked === 226 && !manual && <PostRecovery id={row.id} job={job} />}
      {!!job.done && blocked === 344 && !manual && expanded && (
        <p>请查看 X 的限制提示。手动确认只更新本地状态，不会再次上传或建稿。</p>
      )}
      {manual && (row.status === 'uncertain' || blocked) && (
        <fieldset className="manualResult" disabled={checking}>
          <legend>手动确认</legend>
          <p>请先核对 @{job.account} 的草稿箱。只更新本地记录，不会重发。</p>
          <label>
            <input
              type="radio"
              name={job.id + row.id}
              checked={choice === 'saved'}
              onChange={() => setChoice('saved')}
            />
            已保存到 X
          </label>
          <small>标记同步成功，保留防重发保护。没有草稿编号。</small>
          <label>
            <input
              type="radio"
              name={job.id + row.id}
              checked={choice === 'missing'}
              onChange={() => setChoice('missing')}
            />
            确认未建稿
          </label>
          <small>恢复本地编辑，允许再次同步。若暂时没看到草稿，请稍后再核对。</small>
          <div className="inline">
            <Button
              className="quiet"
              onClick={() => {
                setManual(false)
                setChoice(undefined)
                setIssue('')
              }}
            >
              取消
            </Button>
            <Button
              className={choice === 'missing' ? 'attention' : 'primary'}
              disabled={!choice || checking}
              onClick={() => choice && void check(choice)}
            >
              {checking ? '正在更新…' : '确认更新状态'}
            </Button>
          </div>
        </fieldset>
      )}
      {issue && (
        <p role="alert" className="errorText">
          {issue}
        </p>
      )}
    </div>
  )
}
export function Jobs({
  close,
  refresh,
  id,
  all,
  select,
  reconnect,
  resume,
  pageAccount,
}: {
  close: () => void
  refresh: number
  id?: string
  all?: () => void
  select?: (id: string) => void
  reconnect?: () => void
  resume: Resume
  pageAccount?: string
}) {
  const [jobs, set] = useState<Job[]>([])
  const [error, fail] = useState('')
  const [waiting, wait] = useState(true)
  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout>
    async function update() {
      try {
        const data = id ? [await rpc<Job>('sync.get', { id })] : await rpc<Job[]>('sync.jobs')
        if (!active) return
        set(data)
        if (data.some((j) => !j.done)) timer = setTimeout(update, 1100)
      } catch (e) {
        if (active) fail(describe(e))
      } finally {
        if (active) wait(false)
      }
    }
    void update()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [refresh, id])
  const focus = id && jobs.find((j) => j.id === id)
  return (
    <Modal
      title={id ? (focus && focus.done ? '同步结果' : '同步进度') : '同步记录'}
      close={close}
      footer={
        id ? (
          <>
            <button className="link" onClick={all}>
              全部记录
            </button>
            <span className="grow" />
            {focus && focus.items.some((r) => r.status === 'error' || r.status === 'partial') && (
              <Button onClick={reconnect}>检查连接</Button>
            )}
            <Button onClick={close}>{focus && focus.done ? '完成' : '后台运行'}</Button>
          </>
        ) : null
      }
    >
      {error && <p className="errorText">{error}</p>}
      {waiting && <LoaderCircle className="spin" />}
      {!waiting && !error && !jobs.length && (
        <div className="hint">还没有同步任务。选择文稿后可开始批量检查。</div>
      )}
      {jobs
        .filter((j) => !id || id === j.id)
        .map((j) => (
          <section className="job" key={j.id}>
            {outcome(j)}
            {!!j.remaining && (
              <div className="resumeBatch">
                <p>
                  {j.items.some(mediaDenied)
                    ? '仅检查本批次跳过的稿件。上传失败的稿件请单独检查。'
                    : j.items.some((row) => row.status === 'confirmed')
                      ? '手动确认只更新了原稿状态。其余未提交的稿件需单独确认后保存。'
                      : '批次已停止。仅检查未提交的稿件，已发起建稿的内容不会重发。'}
                </p>
                <Async className={j.items.some(mediaDenied) ? '' : 'primary'} run={() => resume(j.id)}>
                  继续未提交的 {j.remaining} 份
                </Async>
              </div>
            )}
            <div className="inline">
              <small>
                {when(j.created)} · {j.items.length} 份
              </small>
              <span className="grow" />
              {!j.done && j.items.some((r) => r.status === 'queued') && (
                <Async
                  run={async () => {
                    await rpc('sync.cancel', { id: j.id })
                    fail('已申请停止后续稿件。')
                  }}
                >
                  停止后续
                </Async>
              )}
              {!id && (
                <button className="link" onClick={() => select?.(j.id)}>
                  {j.done ? '查看结果' : '查看进度'}
                  <ChevronRight />
                </button>
              )}
            </div>
            {j.items.map((row) => (
              <JobRow
                key={row.id}
                row={row}
                expanded={!!id}
                job={j}
                pageAccount={pageAccount}
                resume={resume}
              />
            ))}
          </section>
        ))}
    </Modal>
  )
}
