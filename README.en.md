# Draftlane · 稿屿

[简体中文](README.md) · English · [MCP tools](docs/Agent.md) · [MIT](LICENSE)

Write Markdown in the Chrome side panel, preview it as an X Article or post, and save selected drafts to X. Organize up to 40 drafts per batch. Draftlane never publishes posts, schedules them, or deletes remote drafts. The extension interface is in Simplified Chinese.

<p align="center">
  <img width="315" src="docs/screenshots/side-preview.png" alt="Article preview in the Chrome side panel">
  <img width="315" src="docs/screenshots/reconciled.png" alt="Confirmed draft in the simulated test account">
</p>

## Get started

1. Download the versioned installation ZIP from GitHub Releases and extract it to a permanent folder. To build from source, follow the development steps below.
2. Open `chrome://extensions/`, enable Developer mode, choose **Load unpacked**, and select `extension/` from the installation archive or `build/extension/` from a source build. Use Chrome 120 or newer.
3. Click the extension icon. Choose **导入** to import the bundled `examples.zip` or the source tree's `examples/` directory. Both samples work offline. Opening **工作台** gives you a larger editor with the same local drafts.
4. Review **检查** for missing media, long posts, layout issues, and formatting changes. To save to X, sign in on x.com in the same Chrome profile, grant site access via **𝕏**, confirm the account, and choose **存到 X 草稿**. Review the batch before saving.

![Full editor with the local library, Markdown source and preview](docs/screenshots/studio.png)

**Optional browser session check.** Under **𝕏**, choose **开启会话核验** and approve the optional cookies and X site permissions. When the viewer is confirmed, the extension can check and save drafts without an open X tab. Chrome sends the login credentials. The worker checks the account marker and CSRF value locally and sends no cookies or raw responses to agents. A 404 from the viewer operation allows a conflict-free navigation fallback. Keep an X tab open in that case. **关闭会话核验** removes the cookies permission. Changing modes or switching accounts revokes Agent write grants.

**Image upload denied (403)** means the affected draft did not reach the creation step. Open X Home in the same browser profile as the extension. When the page account matches the verified session, the extension prefers that tab for media uploads. Otherwise it can upload in the background if there is no conflict. The route is selected before uploading. A rejected upload is never replayed on another route.

**Write restricted (344)** indicates a restriction during draft creation. Uploading an image does not confirm that X saved a draft. An explicit rejection stops the batch. Partial results and ambiguous historical records stay pending until verified. The read-only check compares the full text and ordered attachment IDs.

Keep the original account's X Home tab open and select **重新检查本稿** (Review this draft) in the editor or the sync result. This checks the original draft and images without uploading them. Only **保存 1 份草稿** (Save one draft) starts a new attempt. Closing that X tab blocks the reviewed upload. Skipped batch items are handled separately. A later successful sync or manual confirmation is shown alongside the original result.

In default navigation mode, if the X navigation disappears during a page transition or while a dialog is open, **待核对** pauses writes until the account is verified again. **后台打开 X 首页** opens Home in a background tab and leaves your editor in place. The original Agent grant can resume only for the same account within 30 seconds, without extending its expiry. Signing out or switching accounts clears it.

## How drafts work

Use **草稿库** for work in progress and **已建稿** for drafts created on X. The latter includes receipts awaiting verification and manually confirmed saves. Uncertain or failed attempts stay in **草稿库**. Both folders support search, type filters, bulk export and local deletion. Editing the content moves the local revision back to **草稿库**. Save a copy instead to keep the original in **已建稿**.

Scrolling the editor or preview follows the corresponding passage in the other pane. The side panel keeps your place when switching views. Use the chain icon in the preview toolbar to change this preference. It is on by default and saved locally. The checks panel scrolls independently.

**Pasting from [Rico MD](https://md.ricoui.com/)** works for articles and posts in Markdown mode. Keep the original tab open in the same browser profile and wait for the images to appear. If you already pasted the text, choose **补齐图片 → 授权 Rico MD 并匹配**, grant access to `md.ricoui.com`, check the thumbnails and choose **应用补图**. The editor replaces only the matched image references. You can also enable or revoke access under **设置 → Rico MD 自动补图**.

Once enabled, select all in Rico MD’s source editor and paste as usual. Automatic matching checks the full text and image IDs. If the source has changed, use **补齐图片** to review matches or choose files or a ZIP. Images are saved locally. This action never submits a draft to X.

- Import Markdown articles (`.md`), Markdown posts (`.post.md`), plain posts (`.txt`) or an exported ZIP. Keep local images beside the source or in a subdirectory. A `cover.png` next to the article works as its cover.
- Articles support headings, lists, quotes, links, code, tables, standalone X post links, and images. Captions become adjacent paragraphs. ALT is not uploaded. Posts use readable text and ordered attachments. The preview approximates X's rendering.
- Since v1.4.3, nested items use indented arrows or numbers and retain task checkboxes. Only the first text paragraph gets a marker. Images do not create empty bullets. Quoted lists keep their quote styling. From level eight onward, labels such as `L8` limit indentation on narrow screens. These markers appear in the X draft and leave the Markdown source unchanged.
- **同步成功** covers verification by ID, a full match in the draft list, or manual confirmation. Matching text alone cannot prove which request created it. For **待确认**, check the original account and attachments first. In **核对与确认** or the sync history, choose **手动确认**. **已保存到 X** records manual success without an ID and keeps duplicate protection. **确认未建稿** unlocks local editing and preflight. Both actions update local records only. Agents cannot make this decision. Leave the result pending if the list may still be updating.
- Back up your library as a ZIP before changing profiles. For upgrades, replace the unpacked files in place and reload the extension. Uninstalling can remove local records.

In **连接设置**, **使用长帖** hides the 280-weight warning per account. Confirmed long posts enable it by default. This preference does not verify membership. The 25,000-weight limit and other checks remain active.

After a batch stops, open **同步记录** and select **继续未提交的 N 份**. Review the original account and the new plan before saving. Only unsubmitted items qualify. Manual confirmation never restarts a batch. An optional checkbox lets the batch proceed when X explicitly accepts a post without an ID and the list yields no match or cannot be recognized. The post stays pending. Rejections, connection failures, multiple matches and verification mismatches still stop the batch. Agents cannot enable this option.

For confirmed posts without an ID, **补查编号** performs a single read-only lookup. Only a unique match with an ID updates the receipt. An inconclusive lookup preserves the original result.

X error 226 may indicate a suspected automated request. An explicit rejection stops the batch. Legacy or ambiguous results remain pending. Check the original account and drafts before using **复制帖子正文** to copy the exact post text for manual saving on X. Attachments must be added separately. Only mark the post saved after checking the draft on X.

## Optional Codex connection

The bridge requires Node.js 22.18+ on macOS or Linux. From the extracted installation directory or the local `build/` directory, run the following commands with Chrome installed.

```bash
node agent/draftlane.cjs install
codex mcp add draftlane -- "$(node -p 'process.execPath')" "$PWD/agent/draftlane.cjs" mcp
```

Enable **Agent → 开启本机连接** in the extension and start a new Codex conversation. Run `node agent/draftlane.cjs doctor` to check the connection. Start with `draftlane_status` and `draft_list`. See [the tool reference](docs/Agent.md) for the full list.

While enabled, other processes running as the same OS user can access and edit local drafts. Saving to X from an agent requires a separate 15-minute grant for the selected account. Trusted local clients share that grant. Disconnect when finished. The extension uses the logged-in X web session. Account eligibility and website changes may affect sync.

## Build and test

Use Node.js 24 and npm. The full test suite runs on macOS or Linux. Windows users can load the extension without the local bridge.

```bash
npm ci
npm run build
PLAYWRIGHT_BROWSERS_PATH="$PWD/.playwright" npx playwright install chromium --no-shell
npm run check
npm run pack:local
```

The tests use public samples, temporary browser profiles, and intercepted responses. No X credentials are needed. The packaging step writes the installation archive, source archive and SHA-256 checksums to `release/vX.Y.Z/`.

Draftlane is independent of X. Project code is distributed under the [MIT License](LICENSE). Bundled dependencies have separate notices in each component's `THIRD_PARTY.txt`. See [security](SECURITY.md) and [contributing](CONTRIBUTING.md) before sharing diagnostics or opening a pull request.
