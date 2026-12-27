import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('仓库检查拒绝强制暂存的私有路径，且读取暂存内容而非随后覆盖的工作副本', () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-index-'))
  const env = { ...process.env }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key]
  const options = { cwd: dir, env, stdio: 'pipe' as const }
  const git = (...args: string[]) => execFileSync('git', args, options)
  const check = () => execFileSync(process.execPath, [resolve('scripts/public.mjs')], options)
  try {
    git('init', '-q')
    writeFileSync(join(dir, '.env'), 'fake')
    git('add', '-f', '.env')
    assert.throws(check, /Unapproved public path/)
    git('rm', '--cached', '.env')
    writeFileSync(join(dir, 'README.md'), 'ghp_' + 'x'.repeat(30))
    git('add', 'README.md')
    writeFileSync(join(dir, 'README.md'), 'safe')
    assert.throws(check, /Possible credential/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
