# 贡献与发布 · Contributing

请使用 Node.js 24。按[中文开发说明](README.zh-CN.md#开发和测试)安装依赖和测试浏览器。编辑器位于 `src/ui`，转换和队列位于 `src/core`，网页适配器位于 `src/extension`，本机通信位于 `src/bridge`。

更新使用说明时，请同步修改[英文首页](README.md)和[简体中文版](README.zh-CN.md)，保留顶部的语言切换链接。

## 提交前

1. 私人稿件、临时脚本、日志和自用截图放入 `local/`。测试使用 `examples/`。不要接入个人浏览器资料、真实 X 凭据或生产写入。
2. 修改代码后运行 `npm run check`。使用隔离环境重新生成截图后，先在 `local/qa/` 逐张确认内容，再复制选定文件至 `docs/screenshots/`。
3. 运行 `git add` 暂存选定文件，再运行 `npm run check:public`、`git diff --cached --check` 和 `git diff --cached --stat`。检查器读取暂存区，不能识别所有个人数据。提交前请复核正文、图片与提交邮箱。
4. 新增公开目录、图片或文件类型时，同时审查 `.gitignore` 和 `scripts/public.mjs`。不要用强制添加绕过忽略规则。保持 X 写入仅限草稿，覆盖失败、重复请求和授权撤销路径。

## 维护者发布

- 使用 `npm version patch --no-git-tag-version` 同步更新包版本和锁文件，核对版本说明。先提交并推送主分支。
- `npm run pack:local` 重新构建。只分发本次 `release/vX.Y.Z/SHA256SUMS.txt` 列出的两个 ZIP 和校验文件。不要上传整个本机发布目录。
- 普通分支推送和 PR 运行测试及打包。准备正式发布时，在目标提交上创建并推送与包版本完全一致的 `vX.Y.Z` 标签。标签推送会触发 GitHub Release，测试及校验通过后对外发布附件。工作流不会向 X 写入内容。

Use Node.js 24 and follow the [build instructions](README.md#build-from-source). Keep the [English](README.md) and [Simplified Chinese](README.zh-CN.md) guides in sync, including their language links. Keep private files under `local/`. Stage only reviewed files and run `npm run check:public`, `git diff --cached --check` and `npm run check`. Never use real X credentials in tests. A pushed version tag matching `package.json` triggers a GitHub Release after validation. A normal branch push only builds and tests.
