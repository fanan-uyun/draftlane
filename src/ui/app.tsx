import { createRoot } from 'react-dom/client'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArchiveRestore,
  ArrowUpRight,
  Bot,
  CheckCheck,
  ChevronLeft,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  History,
  LoaderCircle,
  MonitorUp,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Plus,
  Upload,
  RefreshCw,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { analyze } from '../core/analyze.ts'
import {
  type Input,
  type Draft,
  type Folder,
  type Summary,
  type Report,
  describe,
  folderOf,
  isSynced,
  onlyInput,
  ref,
} from '../core/model.ts'
import { draftMediaDenied, pastRestriction, type Job } from '../core/library.ts'
import { makeZip, withDataImages } from '../core/files.ts'
import type { Context } from '../core/rpc.ts'
import type { Plan } from '../core/sync.ts'
import { Access, ImportDialog, Jobs, PlanDialog } from './dialogs.tsx'
import { missingLinks, uniqueLinks } from '../core/image-links.ts'
import { RepairImages } from './repair.tsx'
import { Editor } from './editor.tsx'
import { Preview } from './preview.tsx'
import { editorTops } from './scroll.ts'
import { LibraryPane, Welcome } from './workspace.tsx'
import {
  rpc,
  Button,
  Async,
  Modal,
  KindIcon,
  Tag,
  kindName,
  when,
  side,
  openPage,
  download,
} from './common.tsx'
import { useConnection, AccountChip } from './connection.tsx'
import './app.css'

type Popup =
  | 'repair'
  | 'import'
  | 'agent'
  | 'x'
  | 'history'
  | 'jobs'
  | 'move'
  | 'purge'
  | 'plan'
  | 'conflict'
  | 'prepare'
  | 'progress'
  | 'syncError'
  | ''
type Pane = 'list' | 'editor' | 'preview'
function App() {
  const [theme, setTheme] = useState(
    () =>
      localStorage.getItem('theme') ??
      (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light'),
  )
  const [windowId, setWindowId] = useState<number>()
  const [pane, setPane] = useState<Pane>('list'),
    [sidebar, setSidebar] = useState(true)
  const [menu, showMenu] = useState(false),
    [popup, show] = useState<Popup>('')
  const [items, setItems] = useState<Summary[]>([]),
    [more, hasMore] = useState(false),
    [limit, setLimit] = useState(500)
  const [selection, select] = useState<Set<string>>(new Set()),
    [multi, setMulti] = useState(false)
  const [trash, setTrash] = useState(false),
    [loaded, load] = useState(false)
  const [folder, setFolder] = useState<Folder>('drafts')
  const [counts, setCounts] = useState({ drafts: 0, created: 0 })
  const [doc, setDoc] = useState<Draft>(),
    [state, setState] = useState<Context>({ owner: 'workbench', active: false, agent: false })
  const connection = useConnection(setState)
  const [resume, setResume] = useState(false)
  const [jobId, setJobId] = useState('')
  const [phase, setPhase] = useState('')
  const [progress, setProgress] = useState<{ id: string; done: boolean; ok: boolean; text: string }>()
  const preflight = useRef(0)
  const minimized = useRef(false)
  const submitting = useRef(false)
  const [checks, setChecks] = useState(false),
    [files, setFiles] = useState<File[]>([]),
    [plan, setPlan] = useState<Plan>()
  const [toast, tell] = useState(''),
    [error, fail] = useState(''),
    [refresh, increment] = useState(0)
  const [saved, saveState] = useState<'dirty' | 'busy' | 'saved' | 'conflict'>('saved')
  const [drag, dragging] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null),
    live = useRef<Draft | undefined>(undefined)
  const dirty = useRef(false),
    busy = useRef<Promise<void> | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const conflict = useRef(false),
    init = useRef(true),
    request = useRef(0),
    navigation = useRef(0)
  const listed = items.filter((h) => !!h.trashed === trash && (trash || folderOf(h.status) === folder))
  const chosen = multi ? listed.filter((h) => selection.has(h.id)) : doc ? [doc] : []
  const report = useMemo(() => {
    if (!doc) return
    try {
      return analyze(doc, state.longPosts)
    } catch (e) {
      return {
        layout: {
          method: 'estimate',
          phone: { width: 338, scroll: [] },
          desktop: { width: 680, scroll: [] },
        },
        title: '无法预览',
        kind: doc.kind,
        blocks: [],
        weight: 0,
        media: [],
        stats: {},
        issues: [{ severity: 'error', code: 'exception', message: describe(e) }],
        ok: false,
        errors: 1,
        warnings: 0,
        postText: '',
      } as Report
    }
  }, [doc, state.longPosts])
  const missing = useMemo(() => {
    if (
      !doc ||
      !report?.issues.some((i) => ['missing-image', 'image-source', 'editor-image'].includes(i.code))
    )
      return []
    return missingLinks(doc)
  }, [doc, report])
  const missingCount = uniqueLinks(missing).length
  function render(d?: Draft) {
    live.current = d
    setDoc(d)
  }
  function notice(e: unknown) {
    fail(describe(e))
  }
  const run = (p: Promise<unknown>) => {
    void p.catch(notice)
  }
  function close() {
    preflight.current++
    if (popup === 'prepare') {
      minimized.current = true
    }
    if (popup === 'progress' && progress?.id === jobId && progress.done) setProgress(undefined)
    setResume(false)
    show('')
    fail('')
  }
  function update(d?: Draft) {
    dirty.current = false
    conflict.current = false
    saveState('saved')
    render(d)
    if (d && !d.trashed) localStorage.setItem('current', d.id)
  }
  async function flush() {
    if (timer.current) clearTimeout(timer.current)
    if (conflict.current) throw new Error('存在版本冲突。请先另存副本或重新载入。')
    if (busy.current) return busy.current
    if (!dirty.current) return
    busy.current = (async () => {
      while (dirty.current && live.current) {
        const snap = live.current
        saveState('busy')
        const h = await rpc<Summary>('draft.update', {
          ...ref(snap),
          patch: { ...onlyInput(snap), cover: snap.cover ?? null },
        })
        dirty.current = live.current !== snap
        const current = live.current!
        render({
          ...current,
          version: h.version,
          hash: h.hash,
          status: h.status,
          updated: h.updated,
          message: h.message,
        })
        setItems((list) => [h, ...list.filter((i) => i.id !== h.id)])
        if (folderOf(h.status) !== folderOf(snap.status)) {
          setFolder(folderOf(h.status))
          batch(false)
        }
      }
      saveState('saved')
    })()
      .catch((e) => {
        if (/版本|请刷新|没有找到|请先恢复/.test(describe(e))) {
          conflict.current = true
          saveState('conflict')
          show('conflict')
        } else saveState('dirty')
        throw e
      })
      .finally(() => {
        busy.current = null
      })
    return busy.current
  }
  function change(p: Partial<Input>) {
    if (!live.current || live.current.trashed || conflict.current) return
    const next = { ...live.current, ...p }
    if (p.source?.includes('data:image/')) Object.assign(next, withDataImages(next))
    render(next)
    dirty.current = true
    saveState('dirty')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => run(flush()), side ? 180 : 500)
  }
  function batch(v: boolean) {
    setMulti(v)
    select(new Set())
  }
  async function open(id: string, navigate = true, force = false) {
    if (!force) await flush()
    const serial = ++navigation.current
    const d = await rpc<Draft>('draft.get', { id, includeAssets: true })
    if (serial !== navigation.current || (!force && dirty.current)) return
    update(d)
    if (navigate && !d.trashed) setFolder(folderOf(d.status))
    setChecks(false)
    if (navigate) setPane('editor')
    showMenu(false)
  }
  async function reload() {
    const n = ++request.current
    const current = localStorage.getItem('current')
    const resume = init.current && (!side || localStorage.getItem('side-view') !== 'list')
    const focusId = live.current?.id ?? (resume ? current : undefined)
    const [list, ctx] = await Promise.all([
      rpc<{ total: number; items: Summary[]; counts: Record<Folder, number>; focus?: Summary }>(
        'draft.list',
        { trashed: trash, folder: trash ? undefined : folder, limit, focusId },
      ),
      rpc<Context>('status'),
    ])
    if (n !== request.current) return
    setItems(list.items)
    setCounts(list.counts)
    select((prev) => {
      if (!prev.size) return prev
      const remaining = new Set(list.items.filter((h) => prev.has(h.id)).map((h) => h.id))
      return remaining.size === prev.size ? prev : remaining
    })
    hasMore(list.total > list.items.length && limit < 2000)
    setState(ctx)
    const previous = live.current
    if (!dirty.current && !busy.current) {
      // Follow an open editor across a completed sync. Keep bulk management and
      // the side panel list in their current folder as individual items move out.
      const follow = !trash && !multi && (resume || !side || pane !== 'list')
      const focus = follow && list.focus?.id === (previous?.id ?? current) ? list.focus : undefined
      if (focus && folderOf(focus.status) !== folder) setFolder(folderOf(focus.status))
      const h = previous && (focus ?? list.items.find((i) => i.id === previous.id))
      if (!h) {
        const target = focus ?? list.items.find((i) => i.id === current) ?? list.items[0]
        if (target) await open(target.id, false)
        else update()
      } else if (
        previous &&
        (h.version !== previous.version || h.status !== previous.status || h.message !== previous.message)
      ) {
        const d = await rpc<Draft>('draft.get', { id: h.id, includeAssets: true })
        if (!dirty.current && live.current === previous) update(d)
      }
    }
    if (init.current) {
      init.current = false
      if (side && live.current && localStorage.getItem('side-view') !== 'list') setPane('editor')
    }
    load(true)
  }
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
  }, [theme])
  useEffect(() => {
    void chrome.windows.getCurrent().then((w) => setWindowId(w.id))
    const notify = (m: any) => {
      if (m?.event === 'draftlane-job') setProgress(m.info)
      if (m?.event === 'draftlane-changed') increment((i) => i + 1)
    }
    const error = (e: Event) => fail((e as CustomEvent).detail)
    const before = (e: BeforeUnloadEvent) => {
      if (dirty.current || busy.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    chrome.runtime.onMessage.addListener(notify)
    window.addEventListener('draftlane-error', error)
    const saveSide = () => {
      if (side && dirty.current && !conflict.current) run(flush())
    }
    window.addEventListener('blur', saveSide)
    window.addEventListener('pagehide', saveSide)
    window.addEventListener('beforeunload', before)
    const timer = setInterval(() => {
      void rpc<Context>('status')
        .then(setState)
        .catch(() => {})
    }, 15000)
    return () => {
      clearInterval(timer)
      chrome.runtime.onMessage.removeListener(notify)
      window.removeEventListener('draftlane-error', error)
      window.removeEventListener('blur', saveSide)
      window.removeEventListener('pagehide', saveSide)
      window.removeEventListener('beforeunload', before)
    }
  }, [])
  useEffect(() => {
    run(reload())
  }, [refresh, trash, folder, limit])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        run(flush().then(() => tell('已保存到本地')))
      }
      if (e.key === 'Escape') showMenu(false)
    }
    addEventListener('keydown', key)
    return () => {
      removeEventListener('keydown', key)
    }
  }, [])
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => tell(''), 3600)
      return () => clearTimeout(t)
    }
  }, [toast])
  useEffect(() => {
    if (!error) return
    const d = document.querySelector('dialog[open] .modalBody')
    if (d) {
      const el = document.createElement('div')
      el.className = 'errorText'
      el.setAttribute('role', 'alert')
      el.textContent = error
      d.prepend(el)
      d.scrollTop = 0
      return () => el.remove()
    }
  }, [error, popup])
  useEffect(() => {
    if (side && loaded && doc && !trash)
      localStorage.setItem('side-view', pane === 'list' ? 'list' : 'editor')
  }, [pane, loaded, doc?.id, trash])
  // Follow explicit handoffs only. Ordinary edits and navigation in another view
  // must never take focus away from the local editor.
  useEffect(() => {
    if (windowId == null) return
    function receive(e: StorageEvent) {
      if (e.key !== 'show-' + (side ? 'side' : 'studio') + '-' + windowId || !e.newValue) return
      const { id, tabId } = JSON.parse(e.newValue)
      if (!id) return
      run(
        (async () => {
          if (!side && (await chrome.tabs.getCurrent())?.id !== tabId) return
          if (document.querySelector('dialog[open]') || conflict.current) return
          await flush()
          if (live.current?.id !== id) await open(id)
          else if (live.current) setFolder(folderOf(live.current.status))
          setTrash(false)
          batch(false)
          setChecks(false)
          setPane('editor')
        })(),
      )
    }
    window.addEventListener('storage', receive)
    return () => window.removeEventListener('storage', receive)
  }, [windowId])
  async function switchView() {
    if (windowId == null || conflict.current) return
    // Seed the document before Chrome creates a new panel. An existing panel
    // follows the storage event only after pending edits have been flushed.
    const id = live.current?.trashed ? undefined : live.current?.id
    if (id && !side) {
      localStorage.setItem('current', id)
      localStorage.setItem('side-view', 'editor')
    }
    // sidePanel.open needs to run synchronously in the user gesture.
    await Promise.all([side ? Promise.resolve() : chrome.sidePanel.open({ windowId }), flush()])
    if (id) localStorage.setItem('current', id)
    let tabId: number | undefined
    if (side) {
      const url = chrome.runtime.getURL('index.html')
      const existing = (
        await chrome.runtime.getContexts({
          contextTypes: [chrome.runtime.ContextType.TAB],
          windowIds: [windowId],
        })
      ).find((c) => c.documentUrl === url)
      if (!existing) {
        await chrome.tabs.create({ windowId, url })
        return
      }
      tabId = existing.tabId
      await chrome.tabs.update(tabId, { active: true })
    }
    localStorage.setItem(
      'show-' + (side ? 'studio' : 'side') + '-' + windowId,
      JSON.stringify({ id, tabId, key: crypto.randomUUID() }),
    )
  }
  async function done(id: string, msg: string) {
    close()
    setTrash(false)
    batch(false)
    await open(id, true, true)
    increment((i) => i + 1)
    tell(msg)
  }
  async function add(v: Input) {
    await flush()
    const reply = await rpc('draft.create', { input: v, allowDuplicate: true })
    await done(reply.draft.id, '已创建本地' + kindName(v.kind))
    requestAnimationFrame(() => input.current?.focus())
  }
  async function importFiles(files: File[] = []) {
    await flush()
    setFiles(files)
    show('import')
  }
  function switchLibrary(next: Folder | 'trash') {
    run(
      flush().then(() => {
        navigation.current++
        request.current++
        update()
        batch(false)
        setItems([])
        setLimit(500)
        hasMore(false)
        setTrash(next === 'trash')
        if (next !== 'trash') setFolder(next)
        setPane('list')
        increment((i) => i + 1)
      }),
    )
  }
  async function move() {
    await flush()
    const method = popup === 'purge' ? 'local.purge' : trash ? 'draft.restore' : 'draft.delete'
    const ids = chosen.map((i) => (i.id === live.current?.id ? ref(live.current) : ref(i)))
    await rpc(method, { items: ids, confirmed: method === 'local.purge' })
    if (ids.some((r) => r.id === live.current?.id)) update()
    close()
    batch(false)
    setPane('list')
    tell(trash ? (method === 'local.purge' ? '已永久移除' : '已恢复') : '已移入本地回收站')
    increment((i) => i + 1)
  }
  async function copy(conflicted = false) {
    if (!conflicted) await flush()
    const d = live.current!
    const r = conflicted
      ? await rpc('draft.create', { input: onlyInput(d), allowDuplicate: true })
      : await rpc('draft.duplicate', ref(d))
    await done(r.draft.id, '已另存为独立副本')
  }
  async function exportZip() {
    await flush()
    const docs: Input[] = []
    for (const h of chosen) docs.push(await rpc('draft.get', { id: h.id, includeAssets: true }))
    const name = 'draftlane-' + new Date().toISOString().slice(0, 10) + '.zip'
    download(name, makeZip(docs))
    tell('已导出 ' + docs.length + ' 份本地文稿')
    showMenu(false)
  }
  function syncFailure(e: unknown) {
    setPhase(describe(e))
    show('syncError')
    if (!describe(e).includes('429')) void connection.check(true).catch(notice)
  }
  async function sync(continuation = false) {
    fail('')
    if (submitting.current) {
      show('prepare')
      minimized.current = false
      return
    }
    minimized.current = false
    if (!state.account || !state.connection || state.connection.phase !== 'ready') {
      setResume(true)
      show('x')
      return
    }
    setResume(false)
    const key = ++preflight.current
    setPhase('正在检查稿件格式和图片')
    show('prepare')
    try {
      await flush()
      const ids = chosen.map((i) => (i.id === live.current?.id ? ref(live.current) : ref(i)))
      const result = await rpc<Plan>('sync.plan', { account: state.account, items: ids })
      if (minimized.current || preflight.current !== key) return
      setPlan(result)
      if (
        !continuation &&
        result.ready &&
        !result.warnings &&
        result.rows.length === 1 &&
        !multi &&
        live.current?.status !== 'error'
      )
        await submit(result, false)
      else show('plan')
    } catch (e) {
      if (key === preflight.current) syncFailure(e)
    }
  }
  async function resumeBatch(id: string, mediaId?: string) {
    const key = ++preflight.current
    fail('')
    await flush()
    if (mediaId) await connection.check(true)
    if (key !== preflight.current) return
    const next = mediaId
      ? await rpc<Plan>('local.planMedia', { job: id, id: mediaId })
      : await rpc<Plan>('local.planRemaining', { id })
    if (key !== preflight.current) return
    setPlan(next)
    show('plan')
  }
  async function submit(p: Plan, ackWarnings: boolean, continueAccepted = false) {
    if (submitting.current) return
    submitting.current = true
    minimized.current = false
    setPhase('正在核对 @' + p.account + ' 并启动同步')
    show('prepare')
    try {
      const job = await rpc<Job>('sync.run', {
        account: p.account,
        token: p.token,
        ackWarnings,
        continueAccepted,
      })
      if (!job?.id) throw Error('没有收到同步编号，请查看同步记录。')
      batch(false)
      setJobId(job.id)
      if (!minimized.current) show('progress')
      increment((i) => i + 1)
    } catch (e) {
      syncFailure(e)
    } finally {
      submitting.current = false
    }
  }
  function go(line: number) {
    setPane('editor')
    requestAnimationFrame(() => {
      const t = input.current
      if (!t) return
      const lines = t.value.split('\n'),
        i = Math.max(0, Math.min(line - 1, lines.length - 1))
      const from = lines.slice(0, i).reduce((s, l) => s + l.length + 1, 0)
      t.focus()
      t.setSelectionRange(from, from + lines[i].length)
      t.scrollTop = Math.max(0, editorTops(t, [i + 1])[0] - 64)
    })
  }
  const syncing = doc?.status === 'queued' || doc?.status === 'sending'
  const mediaFailed = doc && draftMediaDenied(doc)
  const oldLimit =
    doc?.kind === 'post' && doc.status === 'uncertain' && pastRestriction(doc.history) === 344
  const pageAccount =
    state.connection?.phase === 'ready' && state.connection.mediaRoute === 'page'
      ? state.account
      : undefined
  const locked = !!(doc?.trashed || syncing || doc?.status === 'uncertain' || saved === 'conflict')
  const ready = loaded && doc && report && !doc.trashed === !trash
  const topAction = () => {
    if (!doc || !report) return
    if (trash)
      return (
        <Button onClick={() => show('move')}>
          <ArchiveRestore />
          恢复
        </Button>
      )
    if (doc.status === 'present' || doc.status === 'confirmed')
      return (
        <Button
          className="primary"
          onClick={() =>
            openPage(
              doc.kind === 'article'
                ? 'https://x.com/compose/articles'
                : 'https://x.com/compose/post/unsent/drafts',
            )
          }
        >
          打开 X 草稿箱 <ArrowUpRight />
        </Button>
      )
    if (doc.status === 'uncertain')
      return (
        <Button
          className="attention"
          onClick={() => {
            setJobId(doc.job!)
            show('progress')
          }}
        >
          核对与确认
        </Button>
      )
    if (doc.remote && doc.status === 'local')
      return (
        <Async className="primary" run={() => copy()}>
          <Copy />
          另存修改版
        </Async>
      )
    if (doc.remote && !syncing)
      return (
        <Button className="primary" onClick={() => openPage(doc.remote!.url)}>
          打开 X 草稿 <ArrowUpRight />
        </Button>
      )
    if (syncing)
      return (
        <Button
          className="quiet"
          onClick={() => {
            setJobId(doc.job!)
            show('progress')
          }}
        >
          <LoaderCircle className="spin" />
          同步中
        </Button>
      )
    if (report.errors)
      return (
        <Button
          className="attention"
          onClick={() => {
            setChecks(true)
            setPane('preview')
          }}
        >
          <AlertTriangle />
          检查 {report.errors} 项错误
        </Button>
      )
    if (mediaFailed && saved === 'saved' && doc.job)
      return pageAccount ? (
        <Async disabled={multi} className="primary" run={() => resumeBatch(doc.job!, doc.id)}>
          <RefreshCw />
          重新检查本稿
        </Async>
      ) : (
        <Button className="primary" onClick={() => show('x')}>
          检查 X 连接
        </Button>
      )
    return (
      <Async disabled={multi} className="primary" run={sync}>
        <CloudUpload />
        {state.account ? '存到 X 草稿' : '连接 X 存草稿'}
      </Async>
    )
  }
  return (
    <main
      className={
        'app pane-' +
        pane +
        (side ? ' side' : '') +
        (!sidebar ? ' collapsed' : '') +
        (drag ? ' dragging' : '')
      }
      onDragOver={(e) => {
        if (!popup && e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          dragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget) dragging(false)
      }}
      onDropCapture={() => dragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        dragging(false)
        if (!popup) run(importFiles([...e.dataTransfer.files]))
      }}
    >
      <header className="top">
        <div className="brand">
          <img width="32" height="32" src="logo.svg" />
          <b>稿屿</b>
          <span>Draftlane</span>
        </div>
        <Button
          title={sidebar ? '收起草稿库' : '展开草稿库'}
          className="icon sidebarBtn"
          onClick={() => setSidebar(!sidebar)}
        >
          {sidebar ? <PanelLeftClose /> : <PanelLeftOpen />}
        </Button>
        <div className="grow" />
        <Button className="quiet connect" title="连接 Agent" onClick={() => show('agent')}>
          <Bot />
          Agent
          <i className={state.active ? 'online' : ''} />
        </Button>
        <AccountChip
          state={state}
          connection={connection}
          open={() => {
            setResume(false)
            show('x')
          }}
        />
        <div className="vline" />
        <Button
          title="切换明暗"
          className="icon theme"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        >
          {theme === 'dark' ? <Sun /> : <Moon />}
        </Button>
        <Button
          title={side ? '打开完整工作台' : '打开侧边栏'}
          className={side ? 'studioLink' : 'icon'}
          disabled={windowId == null || saved === 'conflict'}
          onClick={() => run(switchView())}
        >
          {side ? (
            <>
              <MonitorUp />
              <span>工作台</span>
            </>
          ) : (
            <PanelRight />
          )}
        </Button>
      </header>
      {progress && !popup && (
        <div
          className={'jobStrip ' + (progress.done ? (progress.ok ? 'complete' : 'attention') : '')}
          role="status"
        >
          {progress.done ? (
            progress.ok ? (
              <CheckCheck />
            ) : (
              <AlertTriangle />
            )
          ) : (
            <LoaderCircle className="spin" />
          )}
          <span title={progress.text}>{progress.text}</span>
          <button
            className="link"
            onClick={() => {
              setJobId(progress.id)
              show('progress')
            }}
          >
            {progress.done ? '同步结果' : '同步详情'}
          </button>
          {progress.done && (
            <Button className="icon" title="收起同步结果" onClick={() => setProgress(undefined)}>
              <X />
            </Button>
          )}
        </div>
      )}
      <div className="desk">
        <LibraryPane
          items={listed}
          folder={folder}
          counts={counts}
          chooseFolder={switchLibrary}
          trash={trash}
          current={doc?.id}
          toggleTrash={() => switchLibrary(trash ? folder : 'trash')}
          open={(id) => run(open(id))}
          add={(d) => run(add(d))}
          upload={() => run(importFiles())}
          select={select}
          selection={selection}
          multi={multi}
          setMulti={batch}
          remove={() => show('move')}
          exportZip={exportZip}
          sync={sync}
          jobs={() => show('jobs')}
          purge={() => show('purge')}
          more={more}
          loadMore={() => setLimit(limit + 500)}
        />
        <div className="stage">
          {!loaded ? (
            <div className="welcome">
              <LoaderCircle className="spin" />
            </div>
          ) : !ready || !doc || !report ? (
            <Welcome
              trash={trash}
              folder={folder}
              add={(d) => run(add(d))}
              upload={() => run(importFiles())}
              back={() => switchLibrary(trash ? folder : 'drafts')}
            />
          ) : (
            <>
              <div className="docHead">
                <Button
                  className="icon toList"
                  title="返回列表"
                  onClick={() => run(flush().then(() => setPane('list')))}
                >
                  <ChevronLeft />
                </Button>
                <div className="docName">
                  <KindIcon kind={doc.kind} />
                  <b>{report.title || '未命名' + kindName(doc.kind)}</b>
                </div>
                <span className="saveMark">
                  {saved === 'saved' ? (
                    <>
                      <CheckCheck />
                      已存本地
                    </>
                  ) : saved === 'conflict' ? (
                    '版本冲突'
                  ) : saved === 'busy' ? (
                    '保存中'
                  ) : (
                    '编辑中'
                  )}
                </span>
                <div className="grow" />
                <div className="anchor">
                  <Button className="icon" title="更多操作" onClick={() => showMenu(!menu)}>
                    <MoreHorizontal />
                  </Button>
                  {menu && (
                    <>
                      <button
                        className="dismiss"
                        aria-label="关闭操作菜单"
                        onClick={() => showMenu(false)}
                      />
                      <div className="menu right" onClick={() => showMenu(false)}>
                        {side && !trash && (
                          <>
                            <button onClick={() => run(add({ kind: 'article', source: '' }))}>
                              <Plus />
                              新建文章
                            </button>
                            <button onClick={() => run(add({ kind: 'post', source: '' }))}>
                              <Plus />
                              新建帖子
                            </button>
                            <button onClick={() => run(importFiles())}>
                              <Upload />
                              导入文稿
                            </button>
                            <button onClick={() => show('jobs')}>
                              <History />
                              同步记录
                            </button>
                          </>
                        )}
                        <button onClick={() => show('history')}>
                          <History />
                          稿件记录
                        </button>
                        {!trash && (
                          <button disabled={locked} onClick={() => run(copy())}>
                            <Copy />
                            另存副本
                          </button>
                        )}
                        <button onClick={() => run(exportZip())}>
                          <Download />
                          导出 ZIP
                        </button>
                        {doc.remote && !trash && (
                          <button
                            disabled={doc.status === 'local' || syncing}
                            onClick={() =>
                              run(
                                rpc('sync.verify', ref(doc)).then((h) =>
                                  tell(isSynced(h.status) ? '同步成功' : h.message),
                                ),
                              )
                            }
                          >
                            <RefreshCw />
                            重新回读
                          </button>
                        )}
                        <button
                          disabled={syncing}
                          className="danger"
                          onClick={() => show(trash ? 'purge' : 'move')}
                        >
                          <Trash2 />
                          {trash ? '永久移除' : '移入回收站'}
                        </button>
                      </div>
                    </>
                  )}
                </div>
                {topAction()}
              </div>
              <div className="paneToggle">
                <button aria-pressed={pane !== 'preview'} onClick={() => setPane('editor')}>
                  编辑
                </button>
                <button
                  aria-pressed={pane === 'preview' && !checks}
                  onClick={() => {
                    setPane('preview')
                    setChecks(false)
                  }}
                >
                  预览
                </button>
                <button
                  aria-pressed={pane === 'preview' && checks}
                  onClick={() => {
                    setChecks(true)
                    setPane('preview')
                  }}
                >
                  检查 {report.errors + report.warnings || ''}
                </button>
                {side && pane === 'editor' && (
                  <small role="status" className="sideSave">
                    {saved === 'saved'
                      ? '已存本地'
                      : saved === 'busy'
                        ? '保存中'
                        : saved === 'conflict'
                          ? '版本冲突'
                          : '编辑中'}
                  </small>
                )}
              </div>
              {doc.status !== 'local' && (
                <div className="activity" role="status">
                  <Tag status={doc.status} />
                  <span>
                    {doc.remote && '@' + doc.remote.account}
                    {doc.status === 'confirmed' && '手动确认 · 无编号'}
                    {!isSynced(doc.status) && (
                      <>
                        {doc.remote && ' · '}
                        {mediaFailed
                          ? '图片上传被拒绝（403）· 未建稿'
                          : oldLimit
                            ? 'X 写入受限（344）· 请勿重发'
                            : doc.message}
                      </>
                    )}
                  </span>
                  {doc.job && (
                    <button
                      className="link"
                      onClick={() => {
                        setJobId(doc.job!)
                        show('progress')
                      }}
                    >
                      {syncing ? '查看进度' : '查看结果'}
                    </button>
                  )}
                </div>
              )}
              {saved === 'conflict' && (
                <button className="errorText" onClick={() => show('conflict')}>
                  版本冲突，点击处理
                </button>
              )}
              {missingCount > 0 && !locked && (
                <div className="missingBar" role="status">
                  <AlertTriangle size={16} />
                  <span className="grow">
                    {missingCount} 张图片
                    {report.issues.some((i) => i.code === 'editor-image') ? '只有引用' : '待导入'}
                  </span>
                  <button className="link" onClick={() => show('repair')}>
                    补齐图片
                  </button>
                </div>
              )}
              <div className="panels" key={doc.id}>
                <Editor
                  doc={doc}
                  input={input}
                  r={report}
                  change={change}
                  error={fail}
                  notice={tell}
                  locked={locked}
                />
                <Preview doc={doc} input={input} r={report} go={go} checks={checks} setChecks={setChecks} />
              </div>
            </>
          )}
        </div>
      </div>
      {popup === 'repair' && doc && (
        <RepairImages
          key={doc.id}
          doc={doc}
          links={missing}
          locked={locked}
          close={close}
          apply={(patch, count) => {
            change(patch)
            close()
            tell('已原位补齐 ' + count + ' 张图片')
          }}
        />
      )}
      {popup === 'import' && (
        <ImportDialog initial={files} close={close} done={done} longPosts={state.longPosts} />
      )}
      {(popup === 'x' || popup === 'agent') && (
        <Access
          state={state}
          close={close}
          tab={popup}
          connection={connection}
          resume={resume ? () => sync(true) : undefined}
        />
      )}
      {popup === 'prepare' && (
        <Modal
          title="保存到 X 草稿"
          close={close}
          footer={<Button onClick={close}>{submitting.current ? '后台运行' : '取消检查'}</Button>}
        >
          <div className="syncHero" role="status">
            <LoaderCircle className="spin" />
            <div>
              <strong>{phase}</strong>
              <small>仅保存草稿，不会公开发布</small>
            </div>
          </div>
        </Modal>
      )}
      {popup === 'syncError' && (
        <Modal
          title="同步未确认"
          close={close}
          footer={
            <>
              <Button onClick={() => show('jobs')}>同步记录</Button>
              <Button
                className="primary"
                onClick={() => {
                  setResume(true)
                  show('x')
                }}
              >
                检查 X 连接
              </Button>
            </>
          }
        >
          <div className="errorText" role="alert">
            {phase}
          </div>
          <p>本地文稿已保留。若连接中断，请先查看同步记录和 X 草稿箱，避免重复提交。</p>
        </Modal>
      )}
      {popup === 'progress' && (
        <Jobs
          id={jobId}
          resume={resumeBatch}
          pageAccount={pageAccount}
          close={close}
          refresh={refresh}
          all={() => show('jobs')}
          reconnect={() => show('x')}
        />
      )}
      {popup === 'jobs' && (
        <Jobs
          resume={resumeBatch}
          close={close}
          refresh={refresh}
          select={(id) => {
            setJobId(id)
            show('progress')
          }}
        />
      )}
      {popup === 'plan' && plan && (
        <PlanDialog
          plan={plan}
          close={close}
          run={(ack, cont) => submit(plan, ack, cont)}
          pageAccount={pageAccount}
        />
      )}
      {popup === 'history' && doc && (
        <Modal title="稿件记录" close={close}>
          <p className="meta">
            本地版本 {doc.version} · {kindName(doc.kind)}
          </p>
          {doc.remote && (
            <p>
              <button className="link" onClick={() => openPage(doc.remote!.url)}>
                @{doc.remote.account} · {doc.remote.id} <ExternalLink />
              </button>
            </p>
          )}
          {doc.history.map((e, i) => (
            <div key={i} className="record">
              <small>{when(e.at)}</small>
              <span>{e.detail}</span>
            </div>
          ))}
        </Modal>
      )}
      {(popup === 'move' || popup === 'purge') && (
        <Modal
          title={popup === 'purge' ? '永久移除本地稿件' : trash ? '恢复本地稿件' : '移入回收站'}
          close={close}
          footer={
            <>
              <Button onClick={close}>取消</Button>
              <Async className={trash && popup !== 'purge' ? 'primary' : 'danger'} run={move}>
                {popup === 'purge' ? '永久移除' : trash ? '确认恢复' : '确认删除'}
              </Async>
            </>
          }
        >
          <p>
            已选择 {chosen.length} 份本地稿件。
            {popup === 'purge' ? '移除后无法恢复。' : !trash ? '可以在回收站恢复。' : ''} X
            中的内容不会变动。
          </p>
        </Modal>
      )}
      {popup === 'conflict' && doc && (
        <Modal
          title="其他窗口或 Agent 已修改此稿"
          close={close}
          footer={
            <>
              <Async
                run={async () => {
                  await open(doc.id, true, true)
                  close()
                }}
              >
                放弃本页修改并重载
              </Async>
              <Async className="primary" run={() => copy(true)}>
                另存当前内容
              </Async>
            </>
          }
        >
          <p>已暂停自动保存以保护两份内容。可先保存本页为副本，再比较原稿。</p>
        </Modal>
      )}
      {!popup && (toast || error) && (
        <div role="status" className={'toast ' + (error ? 'bad' : '')}>
          <span>{error || toast}</span>
          <button
            aria-label="关闭通知"
            onClick={() => {
              tell('')
              fail('')
            }}
          >
            <X />
          </button>
        </div>
      )}
      {drag && (
        <div className="dragCover">
          <UploadIcon />
          松开以检查文稿和素材
        </div>
      )}
    </main>
  )
}
function UploadIcon() {
  return <CloudUpload size={32} />
}
createRoot(document.getElementById('root')!).render(<App />)
