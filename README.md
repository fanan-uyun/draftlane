# Draftlane · 稿屿

**English** | [简体中文](README.zh-CN.md)

Write Markdown in Chrome’s side panel and preview it as an X Article or post. Restore missing images and save up to 40 drafts at a time. **Draftlane only creates drafts on X.** It cannot publish, schedule, or delete them.

[Download the latest release](https://github.com/fanan-uyun/draftlane/releases/latest) · [Quick start](#quick-start) · [Markdown and images](#markdown-and-images) · [Connect Codex](#connect-codex) · [Build from source](#build-from-source)

## Quick start

The extension interface is in Simplified Chinese. This guide pairs the labels you’ll see with their English meanings.

1. **Install.** Download `Draftlane-<version>.zip` from [Releases](https://github.com/fanan-uyun/draftlane/releases/latest). Extract it to a permanent folder. The `-source.zip` archive is for developers.
2. **Load the extension.** In Chrome 120 or later, open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**, and select the extracted `extension/` folder containing `manifest.json`.
3. **Try it offline.** Click the Draftlane icon, then **导入** (Import). Choose the bundled `examples.zip` to preview an illustrated article and a long post. You can edit and preview locally without signing in to X or installing Node.js.
4. **Review your draft.** Switch between **编辑** (Edit), **预览** (Preview), and **检查** (Checks). Click a line number to jump to the source. Open **工作台** (Workspace) to see your library, editor, and preview side by side.

![Draftlane workspace showing the local library, Markdown editor and article preview](docs/screenshots/studio.png)

Scroll either pane to follow the same passage in the other. The chain icon toggles linked scrolling. The side panel remembers your place when you switch views. Use the book icon to compare the original formatting and the phone icon to check narrow layouts.

## Save drafts to X

1. Open [X Home](https://x.com/home) in the same browser profile and sign in to the intended account. Keep that tab open.
2. In Draftlane, open **𝕏 → 授权并检测** (Allow access and check account). Confirm that the green `@handle` matches the account you want to use.
3. Choose **存到 X 草稿** (Save as X draft) for one draft or **批量选择** (Select multiple) in the library. Review the media and formatting warnings before confirming.
4. Open **同步结果** (Sync result) to see what X accepted and what Draftlane could verify. Article links open the editor. Post links open the drafts folder.

<p align="center">
  <img width="300" src="docs/screenshots/side-preview.png" alt="An illustrated article in the Chrome side panel">
  <img width="300" src="docs/screenshots/reconciled.png" alt="A verified save in a simulated X account">
</p>

### Account checks

By default, Draftlane checks the account shown in X’s navigation. If it disappears during a page change, Draftlane pauses writes and checks again. **后台打开 X 首页** (Open X Home in the background) keeps your editor in place.

To work without keeping X open, choose **开启会话核验** (Enable session verification) and grant the optional cookie and X site permissions. Wait for X to confirm the account. Draftlane checks it again before saving. The browser handles sign-in credentials. Draftlane never forwards cookies, request headers, or raw X responses to an agent.

If you see **网页回退** (Page fallback), keep the matching X tab open. **关闭会话核验** (Disable session verification) removes the cookie permission. Switching accounts or changing verification modes revokes the previous agent’s permission to save drafts.

## Markdown and images

Import a folder to bring local images in with your text. You can change the draft type before adding it to your library.

| Input | Default behavior |
| --- | --- |
| `.md` or `.markdown` | X Article |
| `.post.md` or `.post.markdown` | Markdown post |
| `.txt` | Plain-text post with editable attachment order |
| Draftlane ZIP | Restore drafts and their images locally |

### A sample article

Save the following as `article.md` beside `cover.png` and `flow.png`. Both images are in the [examples folder](https://github.com/fanan-uyun/draftlane/tree/main/examples).

```md
---
kind: article
title: The colors of the tide
cover: cover.png
---

## Start with the horizon

Watch the **waterline** as the light changes.

> Keep the camera in the same place for each observation.

![Layers of seawater](flow.png "Figure 1. Three bands of color")
```

- **Front matter.** Use `kind: article` or `kind: post` to override the filename. Set `title` or use the first H1 as the article title. A matching H1 appears only once.
- **Cover.** Draftlane prefers your selection, then `cover` in the front matter, then a file in the same folder named `cover.png`, `cover.jpg`, `cover.jpeg` or `cover.webp`, then the first body image. That image stays in the article. Change or disable the automatic cover under **素材** (Media).
- **Image files.** Use static PNG, JPEG, or WebP files up to 5 MiB each. Keep paths relative to the document. You can also drag files in, paste screenshots or embedded images, and use Obsidian image links. Draftlane fetches a remote image only when you request it.
- **Captions.** The quoted title in the image syntax becomes a paragraph below the image. Draftlane merges an identical adjacent caption. It does not fill X’s native caption or ALT fields.
- **Limits.** A batch can contain up to 40 drafts and 44 MiB of text and encoded images. Each source can contain up to 250,000 UTF-16 code units. A cover close to a 5∶2 aspect ratio reduces cropping.

### Paste from Rico MD

[Rico MD](https://md.ricoui.com/) stores images in the browser. Selecting all the Markdown can copy only the `img://` references. Keep the original tab open in the same browser profile and wait for the preview images to load.

- **Already pasted?** Choose **补齐图片 → 授权 Rico MD 并匹配** (Restore images → Allow Rico MD and match). Grant access to `md.ricoui.com`, check the thumbnails, then choose **应用补图** (Apply). Draftlane replaces matched references and keeps your edits.
- **Next time**, select all in Rico MD’s source editor, copy, and paste into Draftlane in Markdown mode. Automatic matching checks the full text and image IDs. You can enable or disable it under **设置 → Rico MD 自动补图** (Settings → Rico MD images).
- **Copied only part of the article?** Use **补齐图片** to review matches, select individual files, or choose a ZIP containing the images. The repair tool ignores the text in the ZIP. Restored images stay with the local draft after you close Rico MD.

### How formatting changes

| Markdown | X Article | X post |
| --- | --- | --- |
| Headings | Article title and two body heading levels | Plain text |
| Bold, italics, strikethrough | Inline styles | Plain text |
| Underline and inline code | Text without the original style | Plain text |
| Paragraphs and rules | Paragraphs and dividers | Line breaks and text separators |
| Lists and tasks | Native top-level lists, indented markers for nested items | Numbers, bullets, and checkboxes |
| Quotes and links | Quote blocks and clickable links | Quote prefixes, link text, and URLs |
| Code blocks and tables | Markdown blocks that preserve the source | Code as text and table cells by row |
| Standalone X post URLs | Embedded posts | URLs that X may expand into cards |
| Images | Images in document order and a separate cover | Up to four ordered attachments |
| Formulas, footnotes, other HTML | Visible source where supported | Readable text |

Nested lists use arrows or numbers. Tasks retain ☑ or ☐. A continuation paragraph keeps the indentation, and an image on its own gets no extra bullet. Inside quotes, lists keep the quote styling. From level eight onward, markers like `L8` save space on narrow screens.

The preview estimates X’s layout. Fonts, crops, link cards, and collapsed content can vary on X. Use **⌘** on macOS or **Ctrl** on Windows and Linux with **B**, **I**, **U**, **K**, or **S** for bold, italic, underline, links, and local save.

## Manage saved drafts

**草稿库** (Draft library) holds work in progress, failed attempts, and drafts awaiting confirmation. **已建稿** (Created on X) holds drafts with an X draft ID, a verified match, or your manual confirmation. Both folders support search, filters, ZIP export, and local deletion. Bulk sync is available only in the draft library.

Saving local edits to a previously synced draft moves the revision back to the library. Its X copy stays unchanged. Use **另存修改版** (Save a revised copy) to keep the original record in **已建稿**.

| Status | What to do |
| --- | --- |
| 本地草稿 · Local draft | Edit and preview locally. Save to X when ready. |
| 同步成功 · Synced | Expand **同步步骤** (Sync steps) to see whether Draftlane verified a draft ID, found a matching post, or recorded your manual confirmation. |
| 已建稿 / 待核对 · Created / Needs review | X returned an ID. Open the existing draft to check the cover or any fields Draftlane could not verify. |
| 待确认 · Unconfirmed | Check the original account’s drafts before doing anything else. An uncertain save is never retried automatically. |
| 同步中止 · Stopped | Review the failed step and the account or upload error. Cancelling a batch stops subsequent items. |

### If a post has no draft ID

Draftlane makes a read-only check after an ambiguous response. You can also open the post drafts on X, keep the tab visible, and choose **核对 X 草稿箱** (Check X drafts). The list check compares the full text and attachment order. The on-screen fallback can match only complete, untruncated posts of up to 120 characters without attachments.

If you can verify the result yourself, choose **手动确认** (Confirm manually) in **同步记录** (Sync history). **已保存到 X** (Saved on X) records success and keeps duplicate protection. **确认未建稿** (Confirm no draft was created) unlocks editing and a new review. Both actions update local records only. An agent cannot make this choice.

For a confirmed post without an ID, **补查编号** (Look up ID) checks for one unique match. A text match alone cannot establish which request created the draft.

### Long posts and interrupted batches

Under **𝕏 → 连接设置** (Connection settings), **使用长帖** (Use long posts) hides the warning for posts over 280 weighted characters on that account. It does not verify membership. Draftlane still checks for missing images and blocks posts over 25,000 weighted characters.

To resume a stopped batch, open **同步记录 → 继续未提交的 N 份** (Continue with N unsubmitted drafts). Review the account and list again. Only items that never reached the creation step qualify.

By default, an uncertain result stops the batch. You can opt to continue when X explicitly accepts a post without returning an ID and a read-only check finds no match or cannot recognize the list. The post remains unconfirmed. Rejections, connection failures, multiple matches, or conflicting results still stop the batch. Agent batches keep the default behavior.

### Common X errors

| Error | Next step |
| --- | --- |
| 403 during image upload | Keep the original account’s X Home tab open. **重新检查本稿** (Review this draft) checks the draft and images locally. Only **保存 1 份草稿** (Save one draft) starts a new attempt. |
| 344 during creation | X restricted the write. A completed upload does not prove that a draft exists. Check the account and drafts before retrying. |
| 226 during creation | X may have flagged the request as automated. Review the notices on X. If no matching draft exists, **复制帖子正文** (Copy post text) lets you save it manually in X. Add attachments separately. |

## Connect Codex

The optional Model Context Protocol (MCP) bridge supports Google Chrome on macOS and Linux with Node.js 22.18 or later. Windows users can use the extension on its own. Run these commands from the extracted installation directory or the `build/` directory of a source build.

```bash
node agent/draftlane.cjs install
codex mcp add draftlane -- "$(node -p 'process.execPath')" "$PWD/agent/draftlane.cjs" mcp
```

In the extension, choose **Agent → 开启本机连接** (Enable local connection). Start a new Codex conversation. Check the connection with `node agent/draftlane.cjs doctor`, or try this prompt in Codex.

> Use draftlane_status and draft_list to show my local articles and posts. Check the drafts I select for missing images and formatting changes. Keep everything local.

While connected, other processes running as the same OS user can read and edit local drafts. Saving drafts to X requires a separate 15-minute grant for the selected account. Local clients share that grant. Disconnect when finished. See the [MCP tool reference in Chinese](docs/Agent.md).

## Update or move your library

Export a ZIP before changing profiles or removing the extension. It contains your drafts and images. Your X session, sync history, and receipts stay out of the backup.

To update, wait for local saves and sync jobs to finish. Copy the new `extension/` contents into the existing folder, then click **Reload** for Draftlane at `chrome://extensions/`. **Do not uninstall the extension to update it.** Uninstalling can remove your local library.

## Build from source

Use Node.js 24 and npm. The complete test suite runs on macOS and Linux.

```bash
npm ci
npm run build
```

Load `build/extension/` in Chrome. To run the checks and create both ZIP archives and their SHA-256 checksums in `release/vX.Y.Z/`, run the following from the repository root.

```bash
PLAYWRIGHT_BROWSERS_PATH="$PWD/.playwright" npx playwright install chromium --no-shell
npm run check
npm run pack:local
```

The checks use sample drafts, temporary browser profiles, and simulated X responses. They require no live X credentials. See [Contributing](CONTRIBUTING.md) for the release process. The [implementation notes](docs/调研与实现.md) and [validation report](docs/验证记录.md) are in Chinese.

## Privacy and license

Draftlane stores drafts and sync history in the current browser profile. It uses your signed-in X web session when you save to X. Account eligibility and changes to X’s web interface can affect saving and verification. Draftlane is independent of X.

Read the [security guide](SECURITY.md) before sharing diagnostics. The project uses the [MIT License](LICENSE). Each bundled component includes dependency notices in `THIRD_PARTY.txt`.

---

**English** | [简体中文](README.zh-CN.md)
