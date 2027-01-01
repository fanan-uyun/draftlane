// Check the Git index itself. Unstaged edits must never mask a staged secret.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const guides = [
  'README.md',
  'README.zh-CN.md',
  'LICENSE',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'docs/Agent.md',
  'docs/调研与实现.md',
  'docs/验证记录.md',
  'docs/screenshots/studio.png',
  'docs/screenshots/side-preview.png',
  'docs/screenshots/reconciled.png',
]
const fixed = new Set([
  ...guides,
  'docs/brand-spec.md',
  '.gitignore',
  '.prettierrc',
  '.github/workflows/check.yml',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'assets/identity.json',
  'assets/logo.svg',
  'assets/start.html',
  'assets/install.command',
  'assets/doctor.command',
  ...[16, 32, 48, 128].map((n) => 'assets/icon' + n + '.png'),
  'examples/article.md',
  'examples/post.txt',
  'examples/cover.png',
  'examples/flow.png',
  'examples/stack.png',
])
const permitted = (path) =>
  fixed.has(path) ||
  /^(?:src\/(?:core|extension|bridge|ui)\/[a-zA-Z0-9-]+\.(?:tsx?|css|html)|tests\/[a-zA-Z0-9-]+\.test\.ts|scripts\/[a-zA-Z0-9-]+\.mjs)$/.test(
    path,
  )
const sensitive = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /(?:github_pat_|gh[pousr]_|sk-(?:proj-)?)[A-Za-z0-9_-]{20,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /(?:auth_token|access_token|refresh_token|ct0)\s*=\s*[a-z0-9%_-]{24,}/i,
  /Bearer\s+[a-z0-9%._-]{32,}/i,
  /\/(?:Users|home)\/[\w.-]+\//,
]
export function checkFile(path, bytes) {
  if (!permitted(path)) throw Error('Unapproved public path: ' + path)
  if (bytes.length > 2 * 1024 * 1024) throw Error('Review large file: ' + path)
  if (path.endsWith('.png')) {
    if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
      throw Error('Invalid PNG: ' + path)
    return
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (text.includes('\0') || sensitive.some((pattern) => pattern.test(text)))
    throw Error('Possible credential, local path or binary data in ' + path)
}

function complete(paths) {
  for (const path of fixed) if (!paths.includes(path)) throw Error('Missing public file: ' + path)
  return paths
}
const git = (...args) => execFileSync('git', args, { maxBuffer: 8 * 1024 * 1024 })
function indexFiles() {
  const entries = git('ls-files', '--stage', '-z').toString().split('\0').filter(Boolean)
  const paths = entries.map((entry) => {
    const match = /^100(?:644|755) ([a-f0-9]+) 0\t(.+)$/.exec(entry)
    if (!match) throw Error('Only regular files without conflicts may be staged')
    const [, hash, path] = match
    if (!permitted(path)) throw Error('Unapproved public path: ' + path)
    checkFile(path, git('cat-file', 'blob', hash))
    return path
  })
  return complete(paths)
}

// Also support rebuilding the source archive without a .git directory.
export function sourceFiles() {
  const paths = existsSync('.git')
    ? indexFiles()
    : complete([
        ...fixed,
        ...['src/core', 'src/extension', 'src/bridge', 'src/ui', 'scripts', 'tests'].flatMap((dir) =>
          readdirSync(dir)
            .map((file) => dir + '/' + file)
            .filter(permitted),
        ),
      ])
  for (const path of paths) {
    let prefix = ''
    for (const part of path.split('/')) {
      prefix += part
      if (lstatSync(prefix).isSymbolicLink()) throw Error('Cannot package a symlink: ' + prefix)
      prefix += '/'
    }
    checkFile(path, readFileSync(path))
  }
  return paths
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const staged = existsSync('.git')
  const paths = staged ? indexFiles() : sourceFiles()
  console.log('Checked ' + paths.length + ' public files (' + (staged ? 'Git index' : 'source tree') + ').')
}
