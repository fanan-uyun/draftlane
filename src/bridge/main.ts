import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { call, host, install, uninstall, endpoint } from './host.ts'
import { fileItems } from './local.ts'
import { mcp, tools } from './tools.ts'
import { makeZip } from '../core/files.ts'
import { analyze } from '../core/analyze.ts'
import { reportInfo } from '../core/library.ts'
import { describe, ensure, type Kind } from '../core/model.ts'
const help = `稿屿 Draftlane 1.4 · 本机草稿工具
  node draftlane.cjs install [--dry-run]       注册 Chrome 本机消息主机
  node draftlane.cjs uninstall                  移除本工具的主机注册
  node draftlane.cjs doctor                     检查安装路径和扩展状态
  node draftlane.cjs mcp                        MCP stdio 服务
  node draftlane.cjs check FILE...              离线检查 md / txt / zip
  node draftlane.cjs pack OUT.zip FILE...       打包便携文稿（不覆盖已有文件）
  node draftlane.cjs import FILE... [--strict]  导入扩展，md 默认为文章，txt 为帖子
  node draftlane.cjs import --post post.md --article long.md
  node draftlane.cjs status
  node draftlane.cjs list [article|post]
  node draftlane.cjs get LOCAL_ID
  node draftlane.cjs export OUT.zip ID...
  node draftlane.cjs call METHOD [JSON|-]       使用 JSON 或从标准输入读取，例 draft.list
  node draftlane.cjs tools                      列出 MCP 工具
所有 X 操作仅限草稿。离线检查无法确认浏览器图片解码、账号权限或实际保存结果。`
function parseFiles(args: string[]) {
  const files: { path: string; kind?: Kind }[] = []
  let kind: Kind | undefined
  for (const v of args) {
    if (v === '--article' || v === '--post') {
      kind = v.slice(2) as Kind
      continue
    }
    if (v === '--strict') continue
    ensure(!v.startsWith('--'), '未知参数 ' + v)
    files.push({ path: resolve(v), kind })
    kind = undefined
  }
  return fileItems(files)
}
async function main() {
  const [cmd, ...args] = process.argv.slice(2)
  if (cmd === 'native') return host(args[0])
  if (cmd === 'mcp') return mcp()
  if (cmd === 'install') return install(args.includes('--dry-run'))
  if (cmd === 'uninstall') return uninstall()
  if (cmd === 'doctor') {
    const i = install(true)
    const status = await call({ method: 'status' }).catch((e) => ({ error: describe(e) }))
    return {
      ...i,
      installed: existsSync(i.host) && existsSync(i.runner),
      socket: existsSync(endpoint),
      status,
    }
  }
  if (cmd === 'check') return parseFiles(args).map((i) => reportInfo(analyze(i)))
  if (cmd === 'pack' || cmd === 'export') {
    const [out, ...rest] = args
    ensure(out && /\.zip$/i.test(out) && rest.length, '需要输出 zip 文件名和输入内容')
    const items = []
    if (cmd === 'pack') items.push(...parseFiles(rest))
    else
      for (const id of rest)
        items.push(await call({ method: 'draft.get', params: { id, includeAssets: true } }))
    writeFileSync(out, makeZip(items), { flag: 'wx', mode: 0o600 })
    return { file: resolve(out), count: items.length }
  }
  if (cmd === 'import')
    return call({
      method: 'draft.import',
      params: { items: parseFiles(args), strict: args.includes('--strict') },
    })
  if (cmd === 'list') return call({ method: 'draft.list', params: { kind: args[0] } })
  if (cmd === 'get') return call({ method: 'draft.get', params: { id: args[0] } })
  if (cmd === 'status') return call({ method: 'status' })
  if (cmd === 'tools')
    return Object.entries(tools).map(([name, t]) => ({ name, description: t.description }))
  if (cmd === 'call') {
    const [method, source] = args
    ensure(method && !method.startsWith('local.') && !method.startsWith('ui.'), '需要 Agent 方法名')
    const params = JSON.parse(source === '-' ? readFileSync(0, 'utf8') : source || '{}')
    return call({ method, params })
  }
  if (cmd && !['help', '-h', '--help'].includes(cmd)) throw new Error('未知命令，请运行 help。')
  console.log(help)
}
main()
  .then((result) => {
    if (result !== undefined) console.log(JSON.stringify(result, null, 2))
  })
  .catch((e) => {
    console.error(describe(e))
    process.exitCode = 1
  })
