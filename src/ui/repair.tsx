import { useEffect, useRef, useState } from 'react'
import { FileArchive, ImageOff, Images, RotateCcw, CheckCircle2 } from 'lucide-react'
import { bindPhotos, matchPhotos, uniqueLinks, type ImageLink, type Photo } from '../core/image-links.ts'
import {
  describe,
  editorImage,
  ensure,
  inspectImage,
  ricoId,
  MAX_TRANSFER,
  type Input,
} from '../core/model.ts'
import { canReadRico, disableRico, enableRico, ricoPhotos } from '../extension/rico.ts'
import { Button, Modal, formatSize } from './common.tsx'
import { capturePaste, loadPhotos } from './paste.ts'

export function RicoConnection({ match, disabled }: { match?: () => Promise<void>; disabled?: boolean }) {
  const [connected, setConnected] = useState<boolean>()
  const [pending, wait] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    const check = () => {
      void canReadRico()
        .then(setConnected)
        .catch(() => setConnected(false))
    }
    check()
    chrome.permissions.onAdded.addListener(check)
    chrome.permissions.onRemoved.addListener(check)
    return () => {
      chrome.permissions.onAdded.removeListener(check)
      chrome.permissions.onRemoved.removeListener(check)
    }
  }, [])
  async function toggle() {
    wait(true)
    fail('')
    try {
      if (!connected) {
        await enableRico()
        setConnected(true)
      } else if (!match) {
        await disableRico()
        setConnected(false)
      }
      await match?.()
    } catch (e) {
      fail(describe(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="ricoAccess">
      <div className="inline">
        <b className="grow">Rico MD 自动补图</b>
        {connected && (
          <small>
            <CheckCircle2 size={13} /> 已开启
          </small>
        )}
      </div>
      <p>
        在同一浏览器中保留 md.ricoui.com 原文页。
        {connected
          ? '全选复制 Markdown，粘贴时自动匹配预览图。'
          : '首次授权后，全选复制即可带图粘贴。只读取文中引用的预览图，可在稿件设置中关闭。'}
      </p>
      <Button
        disabled={disabled || pending || connected == null}
        className={match ? 'primary' : ''}
        onClick={toggle}
      >
        {pending
          ? '正在连接…'
          : match
            ? connected
              ? '从 Rico MD 匹配图片'
              : '授权 Rico MD 并匹配'
            : connected
              ? '关闭自动补图'
              : '开启自动补图'}
      </Button>
      {error && (
        <div className="errorText" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}

export function RepairImages({
  doc,
  links,
  locked,
  close,
  apply,
}: {
  doc: Input
  links: ImageLink[]
  locked: boolean
  close: () => void
  apply: (patch: Partial<Input>, count: number) => void
}) {
  const initial = useRef(doc)
  const chooser = useRef<HTMLInputElement>(null)
  const target = useRef('')
  const [selected, setSelected] = useState(new Map<string, Photo>())
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const rows = uniqueLinks(links)
  const changed = doc.source !== initial.current.source || doc.assets !== initial.current.assets || locked
  const hasPrivate = rows.some((r) => editorImage(r.href))
  function choose(href = '') {
    target.current = href
    const file = chooser.current!
    file.multiple = !href
    file.accept = 'image/png,image/jpeg,image/webp' + (href ? '' : ',.zip')
    file.click()
  }
  const rico = rows.filter((r) => ricoId(r.href))
  async function load(files: File[], images: Photo[] = [], href = '', fromRico = false) {
    if (busy || changed) return
    fail('')
    setBusy(true)
    try {
      const photos = fromRico
        ? await ricoPhotos(rico.filter((r) => !selected.has(r.href)))
        : [...images, ...(await loadPhotos(files))]
      ensure(photos.length, '没有收到图片文件。请粘贴带内嵌图片的图文，或选择图片、含图 ZIP。')
      const pending = rows.filter((r) => !selected.has(r.href))
      const found = href ? new Map([[href, photos[0]]]) : matchPhotos(pending, photos)
      if (
        !href &&
        !found.size &&
        photos.length === 1 &&
        pending.length === 1 &&
        !photos[0].id &&
        !files.some((f) => /\.zip$/i.test(f.name))
      )
        found.set(pending[0].href, photos[0])
      ensure(found.size, '未找到唯一匹配。请在对应图片旁点「选图」，或把图片拖到该行。')
      const next = new Map([...selected, ...found])
      ensure(
        [...next.values()].reduce((n, p) => n + p.data.length, 0) <= MAX_TRANSFER,
        '图片太大，请分批补图。',
      )
      for (const photo of found.values()) inspectImage(photo.data)
      setSelected(next)
    } catch (e) {
      fail(describe(e))
    } finally {
      setBusy(false)
    }
  }
  function save() {
    if (busy || !selected.size || changed) return
    try {
      apply(bindPhotos(doc, links, selected), selected.size)
    } catch (e) {
      fail(describe(e))
    }
  }
  return (
    <Modal
      title="补齐图片"
      close={close}
      onPaste={(event) => {
        event.preventDefault()
        try {
          const clip = capturePaste(event.clipboardData, true, true)
          if (clip) void load(clip.files, clip.photos)
        } catch (e) {
          fail(describe(e))
        }
      }}
      footer={
        <>
          <span className="grow repairCount" role="status">
            {busy ? '正在读取…' : '已匹配 ' + selected.size + ' / ' + rows.length}
          </span>
          <Button onClick={close}>取消</Button>
          <Button className="primary" onClick={save} disabled={!selected.size || busy || changed}>
            应用补图
          </Button>
        </>
      }
    >
      <input
        aria-label="选择补图文件"
        ref={chooser}
        type="file"
        hidden
        onChange={(e) => {
          const files = [...(e.target.files || [])]
          e.target.value = ''
          if (files.length) void load(files, [], target.current)
        }}
      />
      {!!rico.length && (
        <RicoConnection
          disabled={busy || changed || rico.every((r) => selected.has(r.href))}
          match={() => load([], [], '', true)}
        />
      )}
      <div
        className={'repairZone' + (rico.length ? ' compact' : '')}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void load([...e.dataTransfer.files])
        }}
      >
        {rico.length ? (
          <small>也可粘贴图文或拖入图片</small>
        ) : (
          <>
            <Images size={24} />
            <b>在这里粘贴图文或拖入图片</b>
            <small>按图片编号或文件名匹配，只替换图片地址。</small>
          </>
        )}
        <Button disabled={busy || changed} onClick={() => choose()}>
          <FileArchive />
          选择图片或 ZIP
        </Button>
      </div>
      {!rico.length && (
        <p>
          {hasPrivate
            ? '原编辑器只提供了引用。请粘贴带图片的富文本，或选择原图。'
            : '可逐张选择原图。网络图片也可在「素材」中点「下载并替换」。'}
        </p>
      )}
      {changed ? (
        <div className="errorText" role="alert">
          稿件已变化，请关闭窗口后重新补图。
        </div>
      ) : (
        error && (
          <div className="errorText" role="alert">
            {error}
          </div>
        )
      )}
      {rows.map(({ href, alt, line }, i) => {
        const photo = selected.get(href)
        const label = alt || (editorImage(href) ? '图片 ' + (i + 1) : href.split('/').at(-1))
        return (
          <div
            className="repairRow"
            key={href}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              e.stopPropagation()
              const files = [...e.dataTransfer.files]
              if (files.length !== 1 || /\.zip$/i.test(files[0].name)) return void load(files)
              void load(files, [], href)
            }}
          >
            {photo ? (
              <img src={photo.data} alt={label} />
            ) : (
              <span className="imageStub">
                <ImageOff size={18} />
              </span>
            )}
            <div className="grow">
              <b>{label}</b>
              <small>
                第 {line} 行
                {photo && (
                  <>
                    {' '}
                    · <CheckCircle2 size={13} /> {formatSize(inspectImage(photo.data).size)}
                  </>
                )}
              </small>
            </div>
            {photo && (
              <Button
                className="icon"
                title={'取消匹配第 ' + (i + 1) + ' 张'}
                disabled={busy}
                onClick={() => {
                  const next = new Map(selected)
                  next.delete(href)
                  setSelected(next)
                }}
              >
                <RotateCcw />
              </Button>
            )}
            <button className="link" disabled={busy || changed} onClick={() => choose(href)}>
              {photo ? '换图' : '选图'}
            </button>
          </div>
        )
      })}
    </Modal>
  )
}
