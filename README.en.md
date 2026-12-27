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

## How drafts work

- Import Markdown articles (`.md`), Markdown posts (`.post.md`), plain posts (`.txt`) or an exported ZIP. Keep local images beside the source or in a subdirectory. A `cover.png` next to the article works as its cover.
- Articles support headings, lists, quotes, links, code, tables, standalone X post links, and images. Captions become adjacent paragraphs. ALT is not uploaded. Posts use readable text and ordered attachments. The preview approximates X's rendering.
- Since v1.4.3, nested items use indented arrows or numbers and retain task checkboxes. Only the first text paragraph gets a marker. Images do not create empty bullets. Quoted lists keep their quote styling. From level eight onward, labels such as `L8` limit indentation on narrow screens. These markers appear in the X draft and leave the Markdown source unchanged.
- **同步成功** means a matching draft was verified by ID or its full content was confirmed in the account's draft list. Matching text alone cannot prove which request created it. **待确认** means the result is uncertain. Check the draft list before trying again.
- Back up your library as a ZIP before changing profiles. For upgrades, replace the unpacked files in place and reload the extension. Uninstalling can remove local records.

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
