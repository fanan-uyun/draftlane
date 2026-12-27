#!/bin/zsh
# This script is intended to be launched from the assembled Draftlane directory.
set -eu
cd -- "${0:A:h}"
export PATH="$HOME/.n/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null; then
  print '本机未找到 Node.js。Agent 功能需要 Node.js 22.18+ 或 24 LTS。扩展本身可以独立使用。'
  exit 1
fi
NODE="$(node -p 'process.execPath')"
AGENT="$PWD/agent/draftlane.cjs"
if [[ ! -f "$AGENT" ]]; then print '请在解压后的完整目录中运行此脚本。'; exit 1; fi
"$NODE" -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<22||major===22&&minor<18)throw Error("需要 Node.js 22.18 或更高版本")'
print '此操作仅注册本机 Chrome 消息主机，不会安装扩展、登录 X 或写入任何稿件。'
print "请将此目录留在固定位置   $PWD"
"$NODE" "$AGENT" install
CODEX="$(command -v codex || true)"
if [[ -z "$CODEX" && -x /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex ]]; then
  CODEX=/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex
fi
if [[ -n "$CODEX" ]]; then
  if "$CODEX" mcp get draftlane --json >/dev/null 2>&1; then
    print '已存在名为 draftlane 的 Codex 配置，保留原设置。如移动过目录，请检查其路径。'
  else
    choice=''
    if [[ "${1:-}" == '--with-codex' ]]; then
      choice='y'
    elif [[ "${1:-}" != '--without-codex' ]]; then
      printf '同时将稿屿加入当前用户的 Codex MCP 配置？输入 y 确认，直接回车跳过 [y/N] '
      IFS= read -r choice || true
    fi
    if [[ "$choice" == 'y' || "$choice" == 'Y' ]]; then
      "$CODEX" mcp add draftlane -- "$NODE" "$AGENT" mcp
      print '已登记。请重新打开 Codex 会话。'
    fi
  fi
else
  print '没有找到 Codex CLI。可在 Agent 的 MCP 设置中添加以下命令。'
  printf '%q %q mcp\n' "$NODE" "$AGENT"
fi
print '下一步请在 Chrome 加载 extension 目录，打开稿屿，点 Agent → 开启本机连接。'
print 'X 草稿写入权限需在工作台单独开启。'
