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
import { checkMedia, type Job } from '../core/library.ts'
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
async function entry(input: Input, enabled = true) {
  const r = analyze(input)
  await checkMedia(input, r)
  return { input, r, enabled }
}
export function ImportDialog({
  initial,
  close,
  done,
}: {
  initial: File[]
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
      for (const input of list) entries.push(await entry(input))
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
                    : active.r.weight + ' / 280 加权字符'}{' '}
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
}: {
  plan: Plan
  close: () => void
  run: (v: boolean) => Promise<void>
}) {
  const [ack, set] = useState(false)
  return (
    <Modal
      title={'同步到 @' + plan.account + ' 的 X 草稿'}
      close={close}
      footer={
        <>
          <Button onClick={close}>返回</Button>
          <Async
            className="primary"
            disabled={!plan.ready || (!!plan.warnings && !ack)}
            run={() => run(ack)}
          >
            <CloudUpload />
            保存 {plan.rows.length} 份草稿
          </Async>
        </>
      }
    >
      <p className="subtle">按顺序新建，仅保存在 X 草稿箱。写入异常或回读不匹配会停止后续操作。</p>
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
function outcome(j: Job) {
  const n = j.items.length
  const verified = j.items.filter((r) => isSynced(r.status)).length
  const created = j.items.filter((r) => r.remote || isSynced(r.status)).length
  const uncertain = j.items.filter((r) => r.status === 'uncertain').length
  const finished = j.items.filter((r) => !pending(r)).length
  const title = !j.done
    ? '正在保存到 X 草稿'
    : verified === n
      ? '同步成功'
      : uncertain
        ? '等待确认，暂勿重发'
        : created
          ? '已建稿，仍需核对'
          : j.cancelled && !j.items.some((r) => r.status === 'error')
            ? '同步已停止'
            : '未能保存到 X'
  const summary = !j.done
    ? '已处理 ' + finished + ' / ' + n + ' 份'
    : verified === n
      ? n + ' 份草稿'
      : [
          verified && '成功 ' + verified + ' 份',
          created > verified && '已建稿待核对 ' + (created - verified) + ' 份',
          uncertain && '待确认 ' + uncertain + ' 份',
          n > created + uncertain && '未建稿 ' + (n - created - uncertain) + ' 份',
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
function JobRow({ row, expanded, job }: { row: Job['items'][number]; expanded: boolean; job: Job }) {
  const [issue, setIssue] = useState('')
  const [checking, setChecking] = useState(false)
  const check = async () => {
    setIssue('')
    setChecking(true)
    try {
      const d = await rpc('draft.get', { id: row.id })
      const h = await rpc('sync.verify', { id: row.id, version: d.version, job: job.id })
      if (h.status === 'uncertain') setIssue(h.message)
    } catch (e) {
      setIssue(describe(e))
    } finally {
      setChecking(false)
    }
  }
  const article = row.kind === 'article' || row.remote?.url.includes('/articles/')
  const done = isSynced(row.status)
  const url =
    row.remote?.url ||
    (row.status === 'uncertain' || row.status === 'present'
      ? article
        ? 'https://x.com/compose/articles'
        : 'https://x.com/compose/post/unsent/drafts'
      : '')
  return (
    <div className="jobRow">
      <div className="inline">
        {(!done || job.items.length > 1) && <Tag status={row.status} />}
        <b>{row.name}</b>
      </div>
      {!done && (!expanded || !row.steps?.length) && (
        <p className={pending(row) ? 'now' : ''}>{row.detail}</p>
      )}
      {expanded && !!row.steps?.length && (
        <details open={pending(row) || !done} className="track">
          <summary>同步步骤 · {row.steps.length}</summary>
          {row.steps.map((s, i) => {
            const last = i === row.steps!.length - 1
            const interrupted =
              s.status === 'uncertain' ||
              s.status === 'error' ||
              s.status === 'partial' ||
              (!pending(row) && !done && (last || (i === row.steps!.length - 2 && i > 0)))
            const detail =
              last || interrupted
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
                <span>{detail}</span>
              </div>
            )
          })}
        </details>
      )}
      {expanded && !!row.warnings?.length && (
        <details className="track">
          <summary>格式提示 · {row.warnings.length}</summary>
          {row.warnings.map((msg, i) => (
            <p key={i}>{msg}</p>
          ))}
        </details>
      )}
      {job.done &&
        ((row.status === 'uncertain' && !article) ||
          row.status === 'partial' ||
          row.status === 'saved') && (
          <>
            <p>只读核对，不会重发。若未找到，请打开 X 草稿箱并保留页面，再次核对。</p>
            <Button className="primary" disabled={checking} onClick={() => void check()}>
              {checking ? '正在核对…' : row.remote ? '重新回读' : '核对 X 草稿箱'}
            </Button>
            {issue && (
              <p role="alert" className="errorText">
                {issue}
              </p>
            )}
          </>
        )}
      {row.remote && <small className="receipt">X 草稿编号 {row.remote.id}</small>}
      {url && !pending(row) && (
        <Button className={expanded && done ? 'primary' : 'quiet'} onClick={() => openPage(url)}>
          {article && row.remote ? '打开 X 文章草稿' : article ? '核对 X 文章列表' : '打开 X 帖子草稿箱'}{' '}
          <ArrowUpRight />
        </Button>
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
}: {
  close: () => void
  refresh: number
  id?: string
  all?: () => void
  select?: (id: string) => void
  reconnect?: () => void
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
              <JobRow key={row.id} row={row} expanded={!!id} job={j} />
            ))}
          </section>
        ))}
    </Modal>
  )
}
