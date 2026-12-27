import {
  mkdtempSync,
  readdirSync,
  statSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  copyFileSync,
  mkdirSync,
  rmSync,
  chmodSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { zipSync, unzipSync } from 'fflate'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileItems } from '../src/bridge/local.ts'
import { fromFiles, makeZip } from '../src/core/files.ts'

import { guides, sourceFiles } from './public.mjs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
assert.match(version, /^\d+\.\d+\.\d+$/)
const out = resolve('release', 'v' + version)
const name = 'Draftlane-' + version
const root = mkdtempSync(join(tmpdir(), 'draftlane-release-'))
const src = name + '-source'
const files = [name + '.zip', src + '.zip']
const built = [
  '安装Agent.command',
  '检查连接.command',
  '开始使用.html',
  'agent/draftlane.cjs',
  'agent/THIRD_PARTY.txt',
  ...[
    'app.css',
    'app.js',
    'background.js',
    'site.js',
    'index.html',
    'manifest.json',
    'THIRD_PARTY.txt',
    'logo.svg',
    'icon16.png',
    'icon32.png',
    'icon48.png',
    'icon128.png',
  ].map((f) => 'extension/' + f),
]
function copy(from, to) {
  assert.ok(lstatSync(from).isFile(), 'Expected a regular file: ' + from)
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
}
const archive = (dir, file) => {
  const contents = Object.create(null)
  function addTree(path) {
    for (const child of readdirSync(join(root, path), { withFileTypes: true })) {
      const key = path + '/' + child.name
      if (child.isDirectory()) addTree(key)
      else {
        assert.ok(child.isFile())
        const mode = statSync(join(root, key)).mode
        contents[key] = [
          new Uint8Array(readFileSync(join(root, key))),
          { os: 3, attrs: (mode << 16) >>> 0 },
        ]
      }
    }
  }
  addTree(dir)
  const bytes = zipSync(contents, { level: 8 })
  const decoded = unzipSync(bytes)
  for (const [path, [data]] of Object.entries(contents)) assert.deepEqual(decoded[path], data)
  writeFileSync(join(root, file), bytes, { mode: 0o600 })
  const target = join(root, file)
  execFileSync('unzip', ['-tq', target])
  const list = Object.keys(decoded)
  if (dir === name)
    assert.ok(list.includes(dir + '/安装Agent.command') && list.includes(dir + '/开始使用.html'))
  if (dir === name)
    assert.ok(
      list.includes(dir + '/extension/manifest.json') && list.includes(dir + '/agent/draftlane.cjs'),
    )
  console.log(file + ' · ' + list.length + ' entries')
}
try {
  mkdirSync(out, { recursive: true })
  const sources = sourceFiles()
  assert.equal(JSON.parse(readFileSync('build/extension/manifest.json', 'utf8')).version, version)
  for (const path of sources) copy(path, join(root, src, path))
  for (const path of guides) copy(path, join('build', path))
  for (const path of [...built, ...guides]) copy(join('build', path), join(root, name, path))
  const input = fileItems([{ path: 'examples/article.md' }, { path: 'examples/post.txt' }])
  const bytes = makeZip(input)
  assert.deepEqual(fromFiles(new Map([['examples.zip', bytes]])), input)
  writeFileSync('build/examples.zip', bytes)
  copy('build/examples.zip', join(root, name, 'examples.zip'))
  archive(name, files[0])
  archive(src, files[1])
  const hashes = []
  for (const file of files) {
    const source = join(root, file),
      target = join(out, file)
    copyFileSync(source, target)
    chmodSync(target, 0o600)
    hashes.push(
      createHash('sha256')
        .update(await readFile(target))
        .digest('hex') +
        '  ' +
        file,
    )
  }
  writeFileSync(join(out, 'SHA256SUMS.txt'), hashes.join('\n') + '\n')
  console.log('Checked archives: ' + files.join(', '))
} finally {
  rmSync(root, { recursive: true, force: true })
}
