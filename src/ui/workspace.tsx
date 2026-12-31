import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Download,
  FileText,
  FolderOpen,
  FolderCheck,
  History,
  Inbox,
  MessageSquareText,
  Plus,
  Search,
  SquareCheckBig,
  Trash2,
  Upload,
  Undo2,
  X,
} from 'lucide-react'
import { type Input, type Summary, type Kind, type Folder, isSynced } from '../core/model.ts'
import { Async, Button, KindIcon, Tag, when, shortTime, articleSample, postSample } from './common.tsx'

export function LibraryPane({
  items,
  folder,
  counts,
  chooseFolder,
  current,
  trash,
  toggleTrash,
  open,
  add,
  upload,
  select,
  selection,
  multi,
  setMulti,
  remove,
  exportZip,
  sync,
  jobs,
  purge,
  loadMore,
  more,
}: {
  items: Summary[]
  folder: Folder
  counts: Record<Folder, number>
  chooseFolder: (folder: Folder) => void
  current?: string
  trash: boolean
  toggleTrash: () => void
  open: (id: string) => void
  add: (v: Input) => void
  upload: () => void
  select: (s: Set<string>) => void
  selection: Set<string>
  multi: boolean
  setMulti: (v: boolean) => void
  remove: () => void
  exportZip: () => Promise<void>
  sync: () => Promise<void>
  jobs: () => void
  purge: () => void
  loadMore: () => void
  more: boolean
}) {
  const [q, query] = useState(''),
    [kind, filter] = useState<Kind | 'all'>('all')
  const [newMenu, menu] = useState(false)
  const [state, setState] = useState('')
  useEffect(() => {
    query('')
    filter('all')
    setState('')
    menu(false)
  }, [trash, folder])
  const created = folder === 'created'
  const backLabel = created ? '返回已建稿' : '返回草稿库'
  const needle = q.toLowerCase().trim()
  const visible = items.filter(
    (h) =>
      (!needle || [h.name, h.snippet, ...(h.tags ?? [])].join(' ').toLowerCase().includes(needle)) &&
      (kind === 'all' || kind === h.kind) &&
      (!state ||
        (state === 'issues'
          ? h.errors || h.warnings
          : state === 'synced'
            ? isSynced(h.status)
            : state === h.status)),
  )
  const count = selection.size,
    all = visible.length > 0 && visible.every((h) => selection.has(h.id))
  function toggle(id: string) {
    const s = new Set(selection)
    if (s.has(id)) s.delete(id)
    else if (s.size < 40) s.add(id)
    select(s)
  }
  function create(kind: Kind) {
    menu(false)
    query('')
    filter('all')
    setState('')
    add({ kind, source: '' })
  }
  return (
    <aside className="library">
      <div className="libraryHead">
        {!trash ? (
          <div className="libraryActions">
            <div className="anchor">
              <Button className="primary" aria-expanded={newMenu} onClick={() => menu(!newMenu)}>
                <Plus />
                新建
                <ChevronDown />
              </Button>
              {newMenu && (
                <>
                  <button aria-label="关闭新建菜单" className="dismiss" onClick={() => menu(false)} />
                  <div className="menu">
                    <button onClick={() => create('article')}>
                      <FileText />
                      新建文章
                    </button>
                    <button onClick={() => create('post')}>
                      <MessageSquareText />
                      新建帖子
                    </button>
                  </div>
                </>
              )}
            </div>
            <Button onClick={upload}>
              <Upload />
              导入
            </Button>
          </div>
        ) : (
          <Button className="backBtn" onClick={toggleTrash}>
            <Undo2 />
            {backLabel}
          </Button>
        )}
        {!trash && (
          <div className="folders" role="group" aria-label="草稿目录">
            {(['drafts', 'created'] as const).map((key) => (
              <button
                key={key}
                aria-pressed={folder === key}
                onClick={() => key !== folder && chooseFolder(key)}
              >
                {key === 'drafts' ? <FolderOpen /> : <FolderCheck />}
                {key === 'drafts' ? '草稿库' : '已建稿'}
                <small aria-hidden="true">{counts[key]}</small>
              </button>
            ))}
          </div>
        )}
        <div className="search">
          <Search />
          <input
            type="search"
            value={q}
            aria-label="搜索草稿"
            onChange={(e) => query(e.target.value)}
            placeholder="搜索标题、摘要或标签"
          />
        </div>
        <div className="libraryFilters">
          <div className="tabs">
            {(['all', 'article', 'post'] as const).map((v, i) => (
              <button
                key={v}
                aria-pressed={kind === v}
                onClick={() => {
                  filter(v)
                  if (multi) select(new Set())
                }}
              >
                {['全部', '文章', '帖子'][i]}
                {kind === v && <small>{visible.length}</small>}
              </button>
            ))}
          </div>
          <Button
            title={multi ? '退出多选' : '批量选择'}
            className={'icon ' + (multi ? 'active' : '')}
            onClick={() => setMulti(!multi)}
          >
            {multi ? <X /> : <SquareCheckBig />}
          </Button>
        </div>
        {(multi || state || items.length > 6) && (
          <div className="optionsLine">
            {multi && (
              <label>
                <input
                  type="checkbox"
                  checked={all}
                  onChange={() => select(new Set(all ? [] : visible.slice(0, 40).map((h) => h.id)))}
                />{' '}
                {count ? '已选 ' + count : '全选'}
              </label>
            )}
            <select
              value={state}
              aria-label="按状态筛选"
              onChange={(e) => {
                setState(e.target.value)
                select(new Set())
              }}
            >
              <option value="">全部状态</option>
              {(!created || trash) && <option value="local">本地草稿</option>}
              <option value="issues">有格式提示</option>
              {(created || trash) && (
                <>
                  <option value="synced">同步成功</option>
                  <option value="saved">已建稿</option>
                  <option value="partial">待核对</option>
                </>
              )}
              {(!created || trash) && (
                <>
                  <option value="uncertain">待确认</option>
                  <option value="error">同步中止</option>
                </>
              )}
            </select>
          </div>
        )}
      </div>
      <div className="entries scroll" key={trash ? 'trash' : folder}>
        {!visible.length && (
          <div className="noRows">
            <Inbox />
            <b>
              {items.length
                ? '没有匹配的草稿'
                : trash
                  ? '回收站为空'
                  : created
                    ? '还没有已建稿件'
                    : '草稿库为空'}
            </b>
            <small>
              {items.length
                ? '试试其他关键词或类型'
                : trash
                  ? '删除的本地稿件会出现在这里'
                  : created
                    ? '在 X 建稿后，文章和帖子会自动移到这里'
                    : counts.created
                      ? '已保存到 X 的稿件可在「已建稿」中查看'
                      : '新建或导入第一份文稿'}
            </small>
          </div>
        )}
        {visible.map((h) => (
          <div
            className={
              'entry ' +
              (multi ? (selection.has(h.id) ? 'selected' : '') : current === h.id ? 'selected' : '')
            }
            key={h.id}
          >
            {multi && (
              <input
                aria-label={'选择 ' + h.name}
                type="checkbox"
                checked={selection.has(h.id)}
                onChange={() => toggle(h.id)}
              />
            )}
            <button onClick={() => (multi ? toggle(h.id) : open(h.id))} className="entryButton">
              <div className="entryTitle">
                <KindIcon kind={h.kind} />
                <b>{h.name}</b>
              </div>
              <div className="snippet">
                {h.snippet && h.snippet !== h.name
                  ? h.snippet
                  : h.kind === 'post'
                    ? h.weight + ' 加权字符'
                    : h.size + ' 字符'}
              </div>
              <div className="entryMeta">
                <Tag status={h.status} />
                {h.errors > 0 ? (
                  <span className="bad">
                    <AlertTriangle /> {h.errors}
                  </span>
                ) : h.warnings > 0 ? (
                  <span className="warn">
                    <AlertTriangle /> {h.warnings}
                  </span>
                ) : null}
                <span className="grow" />
                <time>
                  {new Date(h.updated).toDateString() === new Date().toDateString()
                    ? shortTime(h.updated)
                    : when(h.updated).split(' ')[0]}
                </time>
              </div>
            </button>
          </div>
        ))}
        {more && (
          <Button className="quiet" onClick={loadMore}>
            加载更多
          </Button>
        )}
      </div>
      {multi ? (
        <div className="batchBar">
          {!trash && !created && (
            <Async className="primary" disabled={!count} run={sync}>
              <CloudUpload />
              批量同步 {count || ''}
            </Async>
          )}
          <div className="inline">
            <Async title="批量导出" disabled={!count} run={exportZip}>
              <Download />
              导出
            </Async>
            <Button title={trash ? '批量恢复' : '批量删除'} disabled={!count} onClick={remove}>
              {trash ? <ArchiveRestore /> : <Trash2 />}
              {trash ? '恢复' : '删除'}
            </Button>
            {trash && (
              <Button title="永久移除" disabled={!count} className="danger" onClick={purge}>
                <Trash2 />
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="libraryFoot">
          <button onClick={jobs}>
            <History />
            同步记录
          </button>
          <button className={trash ? 'current' : ''} onClick={toggleTrash}>
            {trash ? <Undo2 /> : <Trash2 />}
            {trash ? backLabel : '回收站'}
          </button>
        </div>
      )}
    </aside>
  )
}
export function Welcome({
  add,
  upload,
  trash,
  folder,
  back,
}: {
  add: (v: Input) => void
  upload: () => void
  trash: boolean
  folder: Folder
  back: () => void
}) {
  return (
    <div className="welcome">
      <div className="welcomeContent">
        <div className="art" aria-hidden>
          <div className="sheet back" />
          <div className="sheet mid" />
          <div className="sheet front">
            <img src="logo.svg" />
            <i />
            <i />
            <i />
          </div>
        </div>
        <h1>{trash ? '本地回收站' : folder === 'created' ? '已建稿' : '从一份草稿开始'}</h1>
        <p>
          {trash
            ? '这里的更改不会影响 X 上的草稿。'
            : folder === 'created'
              ? '已保存到 X 的文章和帖子会自动归入这里。'
              : '把 Markdown 和图片一起拖进来，先看排版，再存到 X 草稿。'}
        </p>
        {trash || folder === 'created' ? (
          <Button onClick={back}>
            <Undo2 />
            {trash && folder === 'created' ? '返回已建稿' : '返回草稿库'}
          </Button>
        ) : (
          <>
            <div className="starter">
              <button onClick={() => add({ kind: 'article', source: '' })}>
                <FileText />
                <div>
                  <b>写文章</b>
                  <small>长文、封面与嵌入内容</small>
                </div>
                <ChevronRight />
              </button>
              <button onClick={() => add({ kind: 'post', source: '' })}>
                <MessageSquareText />
                <div>
                  <b>写帖子</b>
                  <small>短帖、图片与链接</small>
                </div>
                <ChevronRight />
              </button>
            </div>
            <Button className="primary" onClick={upload}>
              <Upload />
              导入文稿
            </Button>
            <div className="example">
              用示例体验
              <button className="link" onClick={() => add({ kind: 'article', source: articleSample })}>
                Markdown 文章
              </button>
              <button className="link" onClick={() => add({ kind: 'post', source: postSample })}>
                帖子
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
