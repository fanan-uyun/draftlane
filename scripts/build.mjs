import { build } from 'esbuild'
import {
  readFileSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
  chmodSync,
  readdirSync,
  existsSync,
} from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { guides } from './public.mjs'

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const pkg = readJson('package.json'),
  identity = readJson('assets/identity.json')
const id = createHash('sha256')
  .update(Buffer.from(identity.key, 'base64'))
  .digest('hex')
  .slice(0, 32)
  .replace(/[a-f0-9]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)))
if (id !== identity.id) throw new Error('Extension public key mismatch')
const ext = 'build/extension'
for (const path of [ext, 'build/agent']) mkdirSync(path, { recursive: true })
for (const [source, name] of [
  ['install', '安装Agent'],
  ['doctor', '检查连接'],
]) {
  copyFileSync('assets/' + source + '.command', 'build/' + name + '.command')
  chmodSync('build/' + name + '.command', 0o755)
}
const icons = Object.fromEntries([16, 32, 48, 128].map((n) => [n, 'icon' + n + '.png']))
for (const name of [...Object.values(icons), 'logo.svg']) copyFileSync('assets/' + name, ext + '/' + name)
const manifest = {
  manifest_version: 3,
  name: '稿屿 · Draftlane',
  version: pkg.version,
  minimum_chrome_version: '120',
  key: identity.key,
  description: '在本地管理文章和帖子，预检 Markdown 版式，批量保存到 X 草稿。支持 Codex 等本地 Agent。',
  action: { default_title: '打开或收起稿屿侧边栏', default_icon: icons },
  icons,
  permissions: ['storage', 'scripting', 'sidePanel', 'nativeMessaging'],
  optional_permissions: ['cookies'],
  optional_host_permissions: ['https://x.com/*', 'https://upload.x.com/*', 'https://md.ricoui.com/*'],
  background: { service_worker: 'background.js' },
  side_panel: { default_path: 'index.html?side=1' },
  content_security_policy: {
    extension_pages:
      "script-src 'self'; object-src 'none'; connect-src https:; img-src 'self' data: blob:; base-uri 'none'; frame-src 'none'",
  },
}
writeFileSync(ext + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n')
copyFileSync('src/ui/index.html', ext + '/index.html')
copyFileSync('assets/start.html', 'build/开始使用.html')
for (const path of guides) {
  const target = resolve('build', path)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(path, target)
}
const base = {
  bundle: true,
  minify: true,
  metafile: true,
  legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
  alias: { punycode: resolve('node_modules/punycode/punycode.js') },
}
const [browser, agent] = await Promise.all([
  build({
    ...base,
    platform: 'browser',
    entryPoints: {
      app: 'src/ui/app.tsx',
      background: 'src/extension/background.ts',
      site: 'src/extension/site.ts',
    },
    target: 'chrome120',
    outdir: ext,
    format: 'iife',
  }),
  build({
    ...base,
    platform: 'node',
    entryPoints: ['src/bridge/main.ts'],
    format: 'cjs',
    target: 'node22',
    outfile: 'build/agent/draftlane.cjs',
  }),
])
for (const [folder, info] of [
  [ext, browser],
  ['build/agent', agent],
]) {
  const owners = new Set()
  for (const out of Object.values(info.metafile.outputs)) {
    for (const [file, { bytesInOutput }] of Object.entries(out.inputs)) {
      if (!file.includes('node_modules/') || !bytesInOutput) continue
      const match = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)
      if (match) owners.add(match[1])
    }
  }
  const notices = []
  for (const path of [...owners].sort()) {
    if (!existsSync(path + '/package.json')) continue
    const pkg = readJson(path + '/package.json')
    const files = readdirSync(path).filter((p) => /^(licen[sc]e|notice|copying)(\b|[-.])/i.test(p))
    let notice = [
      pkg.name + ' ' + pkg.version + ' · ' + pkg.license,
      'https://www.npmjs.com/package/' + pkg.name,
    ]
    for (const file of files) notice.push(readFileSync(path + '/' + file, 'utf8'))
    if (!files.length) console.warn('Check embedded license for ' + pkg.name)
    notices.push(notice.join('\n'))
  }
  writeFileSync(folder + '/THIRD_PARTY.txt', notices.join('\n\n' + '-'.repeat(70) + '\n\n'))
}
console.log('Draftlane ' + pkg.version + ' · ' + id + ' · ' + ext + ' + build/agent')
