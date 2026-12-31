import { useEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes } from 'react'
import {
  AlertTriangle,
  FileText,
  MessageSquareText,
  X,
  LoaderCircle,
  CheckCircle2,
  Info,
  CircleX,
} from 'lucide-react'
import {
  type Report,
  type Kind,
  type Status,
  isSynced,
  describe,
  type Ref,
  type Summary,
  asData,
  imageMime,
  inspectImage,
  MAX_IMAGE,
  ensure,
  localPath,
  safePath,
} from '../core/model.ts'

export const side = new URLSearchParams(location.search).has('side')
export const kindName = (k: Kind) => (k === 'article' ? '文章' : '帖子')
export const labels: Record<Status, string> = {
  local: '本地草稿',
  queued: '等待同步',
  sending: '正在写入',
  error: '同步中止',
  partial: '待核对',
  uncertain: '待确认',
  present: '同步成功',
  confirmed: '同步成功',
  saved: '已建稿',
  verified: '同步成功',
}
export function Tag({ status }: { status: Status }) {
  return (
    <span className={'status ' + status}>
      {isSynced(status) ? <CheckCircle2 size={13} aria-hidden="true" /> : <i />}
      {labels[status]}
    </span>
  )
}
export function KindIcon({ kind, size = 16 }: { kind: Kind; size?: number }) {
  return kind === 'article' ? <FileText size={size} /> : <MessageSquareText size={size} />
}
export const when = (date: number) =>
  new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
export const shortTime = (date: number) =>
  new Date(date).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export const formatSize = (n: number) =>
  n < 1024
    ? String(n) + ' B'
    : n < 1024 * 1024
      ? Math.ceil(n / 1024) + ' KB'
      : (n / 1024 / 1024).toFixed(1) + ' MB'
export async function rpc<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const res = await chrome.runtime.sendMessage({ channel: 'draftlane-ui', method, params })
  if (!res?.ok) throw new Error(res?.error || '扩展连接已断开，请刷新页面。')
  return res.result
}
export function download(name: string, bytes: Uint8Array, mime = 'application/zip') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
export function Button({
  title,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-label={title} title={title} className={'btn ' + className} {...rest}>
      {children}
    </button>
  )
}
export function Async({
  run,
  children,
  disabled,
  ...rest
}: { run: () => Promise<unknown> } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const [pending, set] = useState(false)
  return (
    <Button
      {...rest}
      disabled={pending || disabled}
      onClick={() => {
        if (pending) return
        set(true)
        void run()
          .catch((e) => window.dispatchEvent(new CustomEvent('draftlane-error', { detail: describe(e) })))
          .finally(() => set(false))
      }}
    >
      {pending ? <LoaderCircle size={15} className="spin" /> : children}
    </Button>
  )
}
export function Modal({
  title,
  close,
  children,
  onPaste,
  wide = false,
  footer,
}: {
  title: string
  close: () => void
  children: ReactNode
  onPaste?: React.ClipboardEventHandler<HTMLDialogElement>
  wide?: boolean
  footer?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      className={wide ? 'wide' : ''}
      ref={ref}
      onPaste={onPaste}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="modalTop">
        <h2>{title}</h2>
        <Button className="icon" title="关闭" onClick={close}>
          <X />
        </Button>
      </div>
      <div className="modalBody">{children}</div>
      {footer && <div className="modalFooter">{footer}</div>}
    </dialog>
  )
}
export function CheckList({
  report,
  go,
}: {
  report: Pick<Report, 'issues' | 'errors' | 'warnings'>
  go?: (line: number) => void
}) {
  if (!report.issues.length)
    return (
      <div className="clean">
        <CheckCircle2 size={17} /> 未发现格式异常
      </div>
    )
  const rank = { error: 0, warn: 1, info: 2 }
  return (
    <div className="checks">
      {[...report.issues]
        .sort((a, b) => rank[a.severity] - rank[b.severity])
        .map((issue, i) => (
          <div className={'issue ' + issue.severity} key={i}>
            {issue.severity === 'error' ? (
              <CircleX />
            ) : issue.severity === 'warn' ? (
              <AlertTriangle />
            ) : (
              <Info />
            )}
            <div>
              {issue.message}{' '}
              {issue.line && go && (
                <button className="link" onClick={() => go(issue.line!)}>
                  第 {issue.line} 行
                </button>
              )}
            </div>
          </div>
        ))}
    </div>
  )
}
export async function fileAsset(file: File, name = file.name) {
  ensure(file.size <= MAX_IMAGE, '图片超过 5 MiB，请压缩后再导入。')
  const mime = imageMime(file.name) || file.type
  ensure(/^image\/(png|jpeg|webp)$/.test(mime), '仅支持 PNG、JPEG、WebP 静态图片。')
  const path = safePath(imageMime(name) ? name : (name || 'image') + '.' + mime.split('/')[1])
  ensure(localPath(path), '文件名无效。')
  const data = asData(new Uint8Array(await file.arrayBuffer()), mime)
  inspectImage(data)
  const dec = await createImageBitmap(file)
  dec.close()
  return { path, data }
}
export type SyncSelection = (Summary | Ref)[]
export const articleSample =
  '# 用 Markdown 写文章\n\n## 把想法写下来\n\n这是 **粗体** 和 *斜体*，也可以放入 [参考链接](https://example.com)。\n\n> 独立成段的引用会保留为引用块。\n\n- 选题\n- 整理资料\n- 核对预览\n\n| 步骤 | 结果 |\n| --- | --- |\n| 预检 | 核查格式 |\n| 同步 | 保存到草稿箱 |\n\n```js\nconst draft = "仅保存草稿"\n```'
export const postSample = '今天的创作清单\n\n- 写下想法\n- 核对措辞\n- 保存草稿'
export function openPage(url: string) {
  void chrome.tabs.create({ url })
}
