import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  ChevronRight,
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  ImageOff,
  Link2,
  Unlink2,
  Monitor,
  Smartphone,
  BookOpenText,
} from 'lucide-react'
import { type Block, type Input, type Run, type Report, webLink } from '../core/model.ts'
import { Button, CheckList } from './common.tsx'
import { useScrollSync } from './scroll.ts'

function Rich({ runs, original }: { runs: Run[]; original?: boolean }) {
  return runs.map((r, i) => {
    let child: ReactNode = r.text
    if (r.styles?.includes('Bold')) child = <strong>{child}</strong>
    if (r.styles?.includes('Italic')) child = <em>{child}</em>
    if (r.styles?.includes('Strikethrough')) child = <del>{child}</del>
    if (original && r.code) child = <code>{child}</code>
    if (original && r.underline) child = <u>{child}</u>
    return r.href && webLink(r.href) ? (
      <a key={i} href={r.href} rel="noreferrer noopener" target="_blank">
        {child}
      </a>
    ) : (
      <span key={i}>{child}</span>
    )
  })
}
export function Picture({
  doc,
  path,
  cover = false,
  label,
}: {
  doc: Input
  path: string
  cover?: boolean
  label?: string
}) {
  const url = doc.assets?.find((a) => a.path === path)?.data
  const [failed, set] = useState('')
  if (!url || url === failed || !/^data:image\/(png|jpeg|webp);base64,/.test(url))
    return (
      <div className="broken">
        <ImageOff /> <span>{label || path || '图片'} · 待补图</span>
      </div>
    )
  return (
    <img
      className={cover ? 'heroImg' : 'contentImg'}
      src={url}
      alt={cover ? '封面预览' : label || path}
      onError={() => set(url)}
    />
  )
}
function TableCell({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
        .map((p, i) =>
          p.startsWith('**') ? (
            <strong key={i}>{p.slice(2, -2)}</strong>
          ) : p.startsWith('`') ? (
            <code key={i}>{p.slice(1, -1)}</code>
          ) : (
            p
          ),
        )}
    </>
  )
}
function ArticleBlock({ b, doc, original }: { b: Block; doc: Input; original?: boolean }) {
  const content = b.runs ? <Rich runs={b.runs} original={original} /> : b.text
  switch (b.type) {
    case 'h1':
      return <h2>{content}</h2>
    case 'h2':
      return <h3>{content}</h3>
    case 'hr':
      return <hr />
    case 'quote':
      return <blockquote>{content}</blockquote>
    case 'ul':
    case 'ol':
      return (
        <div className="listline">
          <span>{b.type === 'ul' ? '•' : b.index + '.'}</span>
          <div>{content}</div>
        </div>
      )
    case 'code':
      return (
        <div className="codebox">
          <small>{b.lang}</small>
          <pre>{b.text}</pre>
        </div>
      )
    case 'table':
      return (
        <div className="tablebox">
          <table>
            <tbody>
              {b.cells?.map((row, i) => (
                <tr key={i}>
                  {row.map((v, j) =>
                    i ? (
                      <td key={j}>
                        <TableCell text={v} />
                      </td>
                    ) : (
                      <th key={j}>
                        <TableCell text={v} />
                      </th>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'image':
      return <Picture path={b.asset!} doc={doc} label={b.imageName} />
    case 'caption':
      return <p className="caption">{content}</p>
    case 'tweet':
      return (
        <a className="embed" href={b.text} target="_blank" rel="noreferrer noopener">
          <Link2 />
          <div>
            <b>X 引用帖</b>
            <small>{b.text}</small>
          </div>
          <ExternalLink />
        </a>
      )
    default:
      return <p>{content}</p>
  }
}
export function PreviewBody({ doc, r, original = false }: { doc: Input; r: Report; original?: boolean }) {
  if (!doc.source.trim() && !doc.title && !doc.quote && !doc.assets?.length)
    return (
      <div className="emptyPreview">
        <div className="paper">
          <i />
          <i />
          <i />
          <i />
        </div>
        <b>等待输入内容</b>
        <span>在编辑区输入后，这里会随之更新。</span>
      </div>
    )
  if (doc.kind === 'post' && !original) {
    const images = r.blocks.filter((b) => b.type === 'image')
    return (
      <div className="postBox">
        <div className="postLabel">
          帖子正文{' '}
          <span>
            {r.weight} / {r.postLimit ?? 280}
          </span>
        </div>
        <div className="postText">{r.postText}</div>
        {r.media.length > 0 && (
          <div className={'gallery n' + r.media.length}>
            {r.media.map((p, i) => (
              <Picture path={p} doc={doc} label={images[i]?.imageName} key={i} />
            ))}
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="article">
      {r.cover && <Picture path={r.cover} doc={doc} cover />}
      {doc.kind === 'article' && <h1>{r.title || '未设置标题'}</h1>}
      {r.blocks.map((b, i) => (
        <ArticleBlock key={i} b={b} doc={doc} original={original} />
      ))}
    </div>
  )
}
const kinds: Record<string, string> = {
  p: '段落',
  h1: '大标题',
  h2: '小标题',
  quote: '引用',
  tweet: '嵌入帖',
  hr: '分隔线',
  style: '强调',
  link: '链接',
  ul: '无序列表项',
  ol: '有序列表项',
  code: '代码块',
  table: '表格',
  image: '图片',
  caption: '图注段落',
}
export function Checks({
  r,
  go,
  overflow = 0,
}: {
  r: Report
  go?: (n: number) => void
  overflow?: number
}) {
  return (
    <div className="inspector">
      <div className={'resultBox ' + (r.errors ? 'red' : r.warnings ? 'amber' : 'green')}>
        {r.errors || r.warnings ? <CircleAlert size={23} /> : <CheckCircle2 size={23} />}
        <div>
          <b>
            {r.errors
              ? r.errors + ' 个问题需要修复'
              : r.warnings
                ? r.warnings + ' 项需要确认'
                : '格式检查通过'}
          </b>
          <small>
            {r.errors
              ? '仍可保存在本地草稿库'
              : '共 ' + r.blocks.length + ' 个区块 · ' + r.media.length + ' 张正文图'}
          </small>
        </div>
      </div>
      <CheckList report={r} go={go} />
      {overflow > 0 && <p className="warningText">预览中有 {overflow} 处代码或表格需要横向滚动。</p>}
      {r.kind === 'article' && (
        <>
          <h4>显示自检</h4>
          {[r.layout.phone, r.layout.desktop].map((v, i) => (
            <div className="metric" key={i}>
              <span>
                {i === 0 ? '窄屏' : '桌面'} · {v.width}px
              </span>
              {v.scroll.length ? (
                <button className="link" disabled={!go} onClick={() => go?.(v.scroll[0].line)}>
                  {v.scroll.length} 处横向滚动
                </button>
              ) : (
                <b>未发现溢出</b>
              )}
            </div>
          ))}
        </>
      )}
      <h4>转换清单</h4>
      {r.kind === 'post' ? (
        <div className="metric">
          <span>X 加权长度</span>
          <b>
            {r.weight} / {r.postLimit ?? 280}
          </b>
        </div>
      ) : (
        <div className="metric">
          <span>独立封面</span>
          <b>{r.cover || '未设置'}</b>
        </div>
      )}
      {Object.entries(r.stats).map(([key, count]) => (
        <div className="metric" key={key}>
          <span>{kinds[key] || key}</span>
          <b>{count}</b>
        </div>
      ))}
      {r.media.length > 0 && (
        <>
          <h4>正文图片顺序</h4>
          {r.blocks
            .filter((b) => b.type === 'image')
            .map((b, i) => (
              <button className="assetJump" key={i} disabled={!go} onClick={() => go?.(b.line)}>
                <span>
                  {i + 1}. {b.asset || b.imageName || '缺失图片'}
                </span>
                {go && <ChevronRight />}
              </button>
            ))}
        </>
      )}
      <p className="subtle">离线预览用于核对内容和顺序。X 的最终字体、裁剪、外链卡片和可见性可能不同。</p>
    </div>
  )
}
export function Preview({
  doc,
  input,
  r,
  go,
  checks,
  setChecks,
}: {
  doc: Input
  input: RefObject<HTMLTextAreaElement | null>
  r: Report
  go: (n: number) => void
  checks: boolean
  setChecks: (v: boolean) => void
}) {
  const [original, setOriginal] = useState(false)
  const [narrow, setNarrow] = useState(false)
  const [overflow, setOverflow] = useState(0)
  const wrap = useRef<HTMLDivElement>(null)
  const [linked, toggle] = useScrollSync(input, wrap, r, original, narrow)
  useEffect(() => {
    if (!wrap.current) return
    const observer = new ResizeObserver(() => {
      const nodes = wrap.current?.querySelectorAll('pre,.tablebox') ?? []
      setOverflow([...nodes].filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1).length)
    })
    observer.observe(wrap.current)
    return () => observer.disconnect()
  }, [r, narrow, checks])
  return (
    <section className="preview">
      <div className="strip">
        <div className="tabs">
          <button aria-pressed={!checks} onClick={() => setChecks(false)}>
            排版预览
          </button>
          <button aria-pressed={checks} onClick={() => setChecks(true)}>
            导入检查{' '}
            {r.errors + r.warnings > 0 && (
              <small className={r.errors ? 'bad' : 'warn'}>{r.errors + r.warnings}</small>
            )}
          </button>
        </div>
        <div className="grow" />
        <Button
          className={'icon ' + (linked ? 'active' : '')}
          title={linked ? '关闭同步滚动' : '开启同步滚动'}
          aria-pressed={linked}
          disabled={checks}
          onClick={toggle}
        >
          {linked ? <Link2 /> : <Unlink2 />}
        </Button>
        <Button
          title={original ? '切回 X 预览' : '查看原稿样式'}
          className={'icon ' + (original ? 'active' : '')}
          disabled={checks}
          onClick={() => setOriginal(!original)}
        >
          <BookOpenText />
        </Button>
        <Button
          className={'icon ' + (narrow ? 'active' : '')}
          disabled={checks}
          title={narrow ? '桌面预览' : '窄屏预览'}
          onClick={() => setNarrow(!narrow)}
        >
          {narrow ? <Monitor /> : <Smartphone />}
        </Button>
      </div>
      <div className={'scroll previewScroll' + (narrow ? ' narrow' : '')} hidden={checks}>
        <div className="previewPaper" ref={wrap}>
          <PreviewBody doc={doc} r={r} original={original} />
        </div>
      </div>
      {checks ? (
        <div className="scroll">
          <Checks r={r} go={go} overflow={overflow} />
        </div>
      ) : (
        <div className="panelFoot">
          {original ? (
            '原稿样式 · 非 X 输出'
          ) : overflow > 0 ? (
            <button onClick={() => setChecks(true)} className="link">
              有 {overflow} 处需横向滚动
            </button>
          ) : (
            '本地预览 · 以 X 实际显示为准'
          )}
          <div className="grow" />
          {doc.kind === 'post' ? (
            <span className={r.weight > (r.postLimit ?? 280) ? 'warn' : ''}>
              {r.weight} / {r.postLimit ?? 280}
            </span>
          ) : (
            <span>{r.blocks.length} 个区块</span>
          )}
        </div>
      )}
    </section>
  )
}
