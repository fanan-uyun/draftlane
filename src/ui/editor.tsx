import { useRef, useState, useLayoutEffect, type RefObject } from 'react'
import {
  Bold,
  Italic,
  Heading1,
  Heading2,
  Heading3,
  Code,
  FileCode2,
  Underline,
  Strikethrough,
  ListChecks,
  Minus,
  Sigma,
  Image as ImageIcon,
  ImageUp,
  List,
  ListOrdered,
  Quote,
  Table2,
  Link,
  AtSign,
  Images,
  SlidersHorizontal,
  Trash2,
  Plus,
  Check,
  ArrowUpRight,
} from 'lucide-react'
import {
  type Input,
  type Draft,
  type Report,
  describe,
  inspectImage,
  tweetId,
  webLink,
} from '../core/model.ts'
import { remoteImage } from './remote.ts'
import { Async, Button, distinctName, fileAsset, formatSize, Modal, kindName } from './common.tsx'
import { Picture } from './preview.tsx'

type EditorProps = {
  doc: Draft
  r: Report
  change: (value: Partial<Input>) => void
  input: RefObject<HTMLTextAreaElement | null>
  error: (s: string) => void
  locked: boolean
}
export function Editor({ doc, r, change, input, error, locked }: EditorProps) {
  const [panel, show] = useState<'assets' | 'settings' | 'table' | 'remote' | 'link' | 'embed' | ''>('')
  const [url, link] = useState('')
  const file = useRef<HTMLInputElement>(null),
    cover = useRef<HTMLInputElement>(null),
    resource = useRef<HTMLInputElement>(null)
  const md = doc.format !== 'text'
  const cursor = useRef<[number, number] | null>(null)
  useLayoutEffect(() => {
    const pos = cursor.current
    cursor.current = null
    if (pos && input.current) {
      input.current.focus()
      input.current.setSelectionRange(...pos)
    }
  })
  const insert = (
    before: string,
    after = '',
    fallback = '',
    patch: Partial<Input> = {},
    standalone = false,
  ) => {
    const box = input.current
    if (!box || locked) return
    const from = box.selectionStart,
      to = box.selectionEnd
    const selection = doc.source.slice(from, to),
      left = doc.source.slice(0, from),
      right = doc.source.slice(to)
    if (!standalone && selection && before && after && left.endsWith(before) && right.startsWith(after)) {
      change({ source: left.slice(0, -before.length) + selection + right.slice(after.length) })
      cursor.current = [from - before.length, to - before.length]
      return
    }
    const pre = standalone && left && !left.endsWith('\n\n') ? (left.endsWith('\n') ? '\n' : '\n\n') : ''
    const post =
      standalone && right && !right.startsWith('\n\n') ? (right.startsWith('\n') ? '\n' : '\n\n') : ''
    const body = selection || fallback
    const pos = left.length + pre.length + before.length
    change({ source: left + pre + before + body + after + post + right, ...patch })
    cursor.current = [pos, pos + body.length]
  }
  const useImage = (path: string, patch: Partial<Input> = {}) => {
    if (!md) {
      change({ ...patch, attachments: [...new Set([...(doc.attachments ?? []), path])] })
      show('')
      return
    }
    const box = input.current
    if (box) box.selectionStart = box.selectionEnd
    insert('![](<' + path + '>)', '', '', patch, true)
    show('')
  }
  const pick = async (list: File[], goal: 'insert' | 'asset' | 'cover') => {
    if (locked || !list.length) return
    try {
      const base = doc.source,
        assets = [...(doc.assets ?? [])],
        added = []
      for (const item of list) {
        const path = distinctName({ ...doc, assets }, item.name)
        const a = await fileAsset(item, path)
        assets.push(a)
        added.push(a)
      }
      if (input.current && input.current.value !== base)
        throw new Error('图片读取期间内容已变化，请重新选择。')
      if (goal === 'cover') change({ assets, cover: added[0].path })
      else if (goal === 'asset') change({ assets })
      else if (!md)
        change({ assets, attachments: [...(doc.attachments ?? []), ...added.map((a) => a.path)] })
      else {
        const box = input.current
        if (box) box.selectionStart = box.selectionEnd
        insert(
          added.map((a) => '![](<' + a.path + '>)').join('\n\n'),
          '',
          '',
          { assets, format: 'markdown' },
          true,
        )
      }
    } catch (e) {
      error(describe(e))
    }
  }
  function lines(mode: string) {
    const b = input.current
    if (!b) return
    const start = doc.source.lastIndexOf('\n', Math.max(-1, b.selectionStart - 1)) + 1
    const end = doc.source.indexOf('\n', Math.max(b.selectionStart, b.selectionEnd - 1))
    const finish = end < 0 ? doc.source.length : end
    const old = doc.source.slice(start, finish)
    const selected = old || { '#': '标题', '##': '标题', '###': '标题', '>': '引用文字' }[mode] || '列表项'
    const content = selected
      .split('\n')
      .map((line, i) => {
        const prefix = mode === '1.' ? i + 1 + '.' : mode
        if (line.startsWith(prefix + ' ')) return line.slice(prefix.length + 1)
        return prefix + ' ' + line.replace(/^(?:#{1,6}|>|[-*+] \[[ xX]\]|[-*+]|\d+\.)\s+/, '')
      })
      .join('\n')
    change({ source: doc.source.slice(0, start) + content + doc.source.slice(finish) })
    cursor.current = [start + (old ? 0 : content.length - selected.length), start + content.length]
  }
  const tools = [
    { label: '一级标题', I: Heading1, do: () => lines('#') },
    { label: '二级标题', I: Heading2, do: () => lines('##') },
    { label: '三级标题', I: Heading3, do: () => lines('###') },
    { label: '粗体', I: Bold, do: () => insert('**', '**', '粗体') },
    { label: '斜体', I: Italic, do: () => insert('*', '*', '斜体') },
    { label: '下划线', I: Underline, do: () => insert('<u>', '</u>', '下划线') },
    { label: '行内代码', I: Code, do: () => insert('`', '`', '代码') },
    {
      label: '链接',
      I: Link,
      do: () => {
        link('')
        show('link')
      },
    },
    { label: '有序列表', I: ListOrdered, do: () => lines('1.') },
    { label: '无序列表', I: List, do: () => lines('-') },
    { label: '引用', I: Quote, do: () => lines('>') },
    { label: '代码块', I: FileCode2, do: () => insert('```\n', '\n```', '代码', {}, true) },
    {
      label: '网络图片',
      I: ImageIcon,
      do: () => {
        link('')
        setFetchError('')
        show('remote')
      },
    },
    { label: '本地上传', I: ImageUp, do: () => file.current?.click() },
    { label: '表格', I: Table2, do: () => show('table') },
    { label: '删除线', I: Strikethrough, do: () => insert('~~', '~~', '删除文字') },
    { label: '任务列表', I: ListChecks, do: () => lines('- [ ]') },
    { label: '分隔线', I: Minus, do: () => insert('---\n', '', '', {}, true) },
    {
      label: '引用 X 帖子',
      I: AtSign,
      do: () => {
        link('')
        show('embed')
      },
    },
    { label: '块级公式', I: Sigma, do: () => insert('$$\n', '\n$$', 'E = mc^2', {}, true) },
  ]
  const [fetchError, setFetchError] = useState('')
  const [columns, setColumns] = useState(3),
    [rows, setRows] = useState(2)
  const table = [
    Array.from({ length: columns }, (_, i) => '列 ' + (i + 1)),
    Array(columns).fill('---'),
    ...Array.from({ length: rows }, () => Array(columns).fill(' ')),
  ]
    .map((row) => '| ' + row.join(' | ') + ' |')
    .join('\n')
  const external = [
    ...new Set([...doc.source.matchAll(/!\[[^\]\n]*\]\(\s*<?(https:\/\/[^\s)>]+)/gi)].map((m) => m[1])),
  ]
  const importRemote = async (url: string, existing = false) => {
    setFetchError('')
    try {
      const image = await remoteImage(url)
      if (input.current?.value !== doc.source) throw new Error('正文已变化，请重试。')
      const a = await fileAsset(image)
      const assets = [...(doc.assets ?? []), a]
      if (existing) {
        const source = doc.source.replace(
          /(!\[[^\]\n]*\]\(\s*<?)(https:\/\/[^\s)>]+)/gi,
          (_, p, x) => p + (x === url ? a.path : x),
        )
        change({ source, assets })
        show('')
      } else useImage(a.path, { assets })
    } catch (e) {
      setFetchError(describe(e))
    }
  }
  const at = (goal: 'insert' | 'cover' | 'asset') => (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    void pick(files, goal)
  }
  const count = doc.assets?.length || 0
  return (
    <section className="editor">
      <div className="strip">
        <div className="modes">
          <button aria-pressed={md} disabled={locked} onClick={() => change({ format: 'markdown' })}>
            Markdown
          </button>
          <button aria-pressed={!md} disabled={locked} onClick={() => change({ format: 'text' })}>
            纯文本
          </button>
        </div>
        <div className="grow" />
        <Button className="quiet" title="稿件设置" onClick={() => show('settings')}>
          <SlidersHorizontal />
          设置
        </Button>
      </div>
      <div className="toolbar">
        {tools.map(({ label, I, do: action }, i) => (
          <Button
            key={label}
            className="icon tool"
            title={label}
            disabled={locked || (!md && ![12, 13, 18].includes(i))}
            onMouseDown={(e) => e.preventDefault()}
            onClick={action}
          >
            <I />
          </Button>
        ))}
      </div>
      <textarea
        spellCheck={false}
        aria-label="稿件正文"
        ref={input}
        value={doc.source}
        readOnly={locked}
        onChange={(e) => change({ source: e.target.value })}
        placeholder={
          doc.kind === 'article' && md
            ? '# 写下文章标题\n\n在这里输入 Markdown，或粘贴你的文章…'
            : '写下你的想法…'
        }
        onKeyDown={(e) => {
          if (!(e.metaKey || e.ctrlKey) || !md || locked) return
          const shortcut = ({ b: '粗体', i: '斜体', u: '下划线', k: '链接' } as Record<string, string>)[
            e.key.toLowerCase()
          ]
          if (shortcut) {
            e.preventDefault()
            tools.find((t) => t.label === shortcut)?.do()
          }
        }}
        onPaste={(e) => {
          const images = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
          if (images.length) {
            e.preventDefault()
            void pick(images, 'insert')
          }
        }}
        onDragOver={(e) => {
          if ([...e.dataTransfer.items].some((i) => i.type.startsWith('image/'))) e.preventDefault()
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files]
          if (files.length && files.every((f) => f.type.startsWith('image/'))) {
            e.preventDefault()
            e.stopPropagation()
            void pick(files, 'insert')
          }
        }}
      />
      <div className="panelFoot">
        <button className="textAction" onClick={() => show('assets')}>
          <Images /> 素材 {count > 0 && <b>{count}</b>}
        </button>
        {doc.kind === 'article' && (
          <button className="textAction" disabled={locked} onClick={() => cover.current?.click()}>
            {r.cover ? (
              <>
                <Check /> 已选封面
              </>
            ) : (
              <>
                <Plus /> 添加封面
              </>
            )}
          </button>
        )}
        <div className="grow" />
        <span>{[...doc.source].length.toLocaleString()} 字符</span>
      </div>
      <input
        ref={file}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={at('insert')}
      />
      <input
        ref={cover}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={at('cover')}
      />
      <input
        ref={resource}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={at('asset')}
      />
      {panel === 'table' && (
        <Modal
          title="插入表格"
          close={() => show('')}
          footer={
            <Button
              className="primary"
              onClick={() => {
                if (input.current) input.current.selectionStart = input.current.selectionEnd
                insert(table, '', '', {}, true)
                show('')
              }}
            >
              插入表格
            </Button>
          }
        >
          <div className="inline">
            <label className="field">
              列数
              <select value={columns} onChange={(e) => setColumns(Number(e.target.value))}>
                {Array.from({ length: 10 }, (_, i) => (
                  <option key={i}>{i + 1}</option>
                ))}
              </select>
            </label>
            <label className="field">
              数据行
              <select value={rows} onChange={(e) => setRows(Number(e.target.value))}>
                {Array.from({ length: 20 }, (_, i) => (
                  <option key={i}>{i + 1}</option>
                ))}
              </select>
            </label>
          </div>
          <pre className="tableExample">{table}</pre>
        </Modal>
      )}
      {panel === 'remote' && (
        <Modal
          title="网络图片"
          close={() => show('')}
          footer={
            <Async className="primary" disabled={!webLink(url)} run={() => importRemote(url)}>
              读取并插入
            </Async>
          }
        >
          <label className="field">
            HTTPS 图片直链
            <input value={url} autoFocus placeholder="https://…" onChange={(e) => link(e.target.value)} />
          </label>
          <p className="subtle">
            确认后直接请求图片网站，不带 Cookie 或引荐来源。仅支持允许跨域读取的静态图片，最大 5 MiB。
          </p>
          {fetchError && <div className="errorText">{fetchError}</div>}
        </Modal>
      )}
      {panel === 'settings' && (
        <Settings doc={doc} change={change} close={() => show('')} locked={locked} />
      )}
      {(panel === 'embed' || panel === 'link') && (
        <Modal
          title={panel === 'embed' ? '引用 X 帖子' : '插入链接'}
          close={() => show('')}
          footer={
            <Button
              className="primary"
              disabled={panel === 'embed' ? !tweetId(url) : !webLink(url)}
              onClick={() => {
                if (panel === 'embed') {
                  if (input.current) input.current.selectionStart = input.current.selectionEnd
                  insert(url.trim(), '', '', {}, true)
                } else insert('[', '](<' + url.trim() + '>)', '链接文字')
                show('')
              }}
            >
              插入
            </Button>
          }
        >
          <label className="field">
            网址
            <input
              autoFocus
              value={url}
              onChange={(e) => link(e.target.value)}
              placeholder={panel === 'embed' ? 'https://x.com/…/status/…' : 'https://…'}
            />
          </label>
          <p className="subtle">
            {panel === 'embed'
              ? '独立链接在文章中会转换成嵌入帖，在帖子中保留链接。'
              : '只支持 HTTP 和 HTTPS 链接。'}
          </p>
        </Modal>
      )}
      {panel === 'assets' && (
        <Modal
          title={'本地素材 · ' + count}
          close={() => show('')}
          footer={
            <>
              <Button disabled={locked} onClick={() => resource.current?.click()}>
                <Plus /> 添加图片
              </Button>
              <Button className="primary" onClick={() => show('')}>
                完成
              </Button>
            </>
          }
        >
          <p className="subtle">正文引用的图片和封面才会上传。图片标题作为图下说明，ALT 不会自动填写。</p>
          {external.map((url) => (
            <div className="assetLine" key={url}>
              <span className="grow">{url}</span>
              <Async run={() => importRemote(url, true)}>下载并替换</Async>
            </div>
          ))}
          {external.length > 0 && (
            <p className="subtle">
              点下载会直接请求该图片网站，不带 Cookie，成功后用本地图片替换文中的对应引用。
            </p>
          )}
          {fetchError && <p className="errorText">{fetchError}</p>}
          {!!doc.attachments?.length && (
            <div>
              <b>附件顺序</b>
              {doc.attachments.map((path, i) => (
                <div className="metric" key={i}>
                  <span>
                    {i + 1}. {path}
                  </span>
                  <button
                    className="link"
                    disabled={locked || i === 0}
                    onClick={() => {
                      const order = [...doc.attachments!]
                      order.splice(i, 1)
                      order.splice(i - 1, 0, path)
                      change({ attachments: order })
                    }}
                  >
                    上移
                  </button>
                </div>
              ))}
            </div>
          )}
          {!count && <div className="hint">可以粘贴截图或将图片直接拖入 Markdown 编辑区。</div>}
          {doc.assets?.map((a) => {
            let desc = ''
            try {
              const m = inspectImage(a.data)
              desc = m.w + ' × ' + m.height + ' · ' + formatSize(m.size)
            } catch {
              desc = '格式异常'
            }
            return (
              <div key={a.path} className="assetLine">
                <Picture doc={doc} path={a.path} />
                <div className="grow">
                  <b>{a.path}</b>
                  <small>{desc}</small>
                  <div className="inline">
                    {doc.attachments?.includes(a.path) ? (
                      <button
                        className="link"
                        disabled={locked}
                        onClick={() =>
                          change({ attachments: doc.attachments?.filter((path) => path !== a.path) })
                        }
                      >
                        移出附件
                      </button>
                    ) : (
                      <button className="link" disabled={locked} onClick={() => useImage(a.path)}>
                        {md ? '插入正文' : '作为附件'} <ArrowUpRight />
                      </button>
                    )}
                    {doc.kind === 'article' && (
                      <button
                        className="link"
                        disabled={locked}
                        onClick={() => change({ cover: r.cover === a.path ? '' : a.path })}
                      >
                        {r.cover === a.path ? '取消封面' : '用作封面'}
                      </button>
                    )}
                  </div>
                </div>
                <Button
                  className="icon"
                  title={'移除 ' + a.path}
                  disabled={locked || r.media.includes(a.path) || r.cover === a.path}
                  onClick={() => change({ assets: doc.assets?.filter((i) => i.path !== a.path) })}
                >
                  <Trash2 />
                </Button>
              </div>
            )
          })}
          {doc.kind === 'article' && (
            <div className="inline">
              <button className="link" disabled={locked} onClick={() => change({ cover: undefined })}>
                自动识别封面
              </button>
              <button className="link" disabled={locked} onClick={() => change({ cover: '' })}>
                不使用封面
              </button>
            </div>
          )}
        </Modal>
      )}
    </section>
  )
}
function Settings({
  doc,
  locked,
  change,
  close,
}: {
  doc: Draft
  locked: boolean
  change: (v: Partial<Input>) => void
  close: () => void
}) {
  const [draft, set] = useState({
    kind: doc.kind,
    title: doc.title || '',
    tags: doc.tags?.join(', ') ?? '',
    quote: doc.quote || '',
  })
  return (
    <Modal
      title="稿件设置"
      close={close}
      footer={
        <>
          <Button onClick={close}>取消</Button>
          <Button
            disabled={locked}
            className="primary"
            onClick={() => {
              change({
                ...draft,
                tags: draft.tags
                  .split(/[,，]/)
                  .map((t) => t.trim())
                  .filter(Boolean),
              })
              close()
            }}
          >
            应用
          </Button>
        </>
      }
    >
      <label className="field">
        稿件类型
        <select
          value={draft.kind}
          disabled={!!doc.remote}
          onChange={(e) => set({ ...draft, kind: e.target.value === 'article' ? 'article' : 'post' })}
        >
          <option value="article">文章</option>
          <option value="post">帖子</option>
        </select>
      </label>
      <label className="field">
        {kindName(draft.kind)}标题
        <input
          value={draft.title}
          placeholder={draft.kind === 'article' ? '默认读取文首标题或第一个 H1' : '可选，放在帖子首行'}
          onChange={(e) => set({ ...draft, title: e.target.value })}
        />
      </label>
      <label className="field">
        引用帖子
        <input
          placeholder="可选，附在文末的状态链接"
          value={draft.quote}
          onChange={(e) => set({ ...draft, quote: e.target.value })}
        />
      </label>
      <label className="field">
        本地标签
        <input
          placeholder="用逗号分隔"
          value={draft.tags}
          onChange={(e) => set({ ...draft, tags: e.target.value })}
        />
      </label>
    </Modal>
  )
}
