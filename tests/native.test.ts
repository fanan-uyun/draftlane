import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, cpSync, writeFileSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createConnection } from 'node:net'
import { randomBytes } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Reader, encodeNative } from '../src/bridge/host.ts'
import { frames, Reassembler } from '../src/core/framing.ts'
import { Library, openLibrary } from '../src/core/library.ts'
import { execute, wrap } from '../src/core/rpc.ts'
import { Queue } from '../src/core/sync.ts'

const script = resolve('build/agent/draftlane.cjs')
// Use incompressible pixels to exercise multi-frame IPC without committing a large file.
function makeStressCover() {
  const u32 = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  function chunk(tag: string, bytes: Buffer) {
    const data = Buffer.concat([Buffer.from(tag), bytes])
    return Buffer.concat([u32(bytes.length), data, u32(crc32(data))])
  }
  const width = 1800,
    height = 720,
    stride = 1 + 3 * width
  const rows = randomBytes(stride * height)
  for (let i = 0; i < rows.length; i += stride) rows[i] = 0
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rows, { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const origin = 'chrome-extension://' + JSON.parse(readFileSync('assets/identity.json', 'utf8')).id + '/'
test('原生消息在任意字节边界分包，支持含 emoji 的大包，拒绝缺帧', () => {
  const doc = { data: '汉字🙂'.repeat(180000) }
  const key = crypto.randomUUID(),
    chunks = frames(key, doc)
  assert.ok(chunks.length > 1)
  const reader = new Reader(),
    recv = new Reassembler()
  const all = Buffer.concat(chunks.map(encodeNative))
  let result
  for (let i = 0; i < all.length; i += 4237)
    reader.push(all.subarray(i, i + 4237), (m) => {
      result = recv.read(m)
    })
  assert.deepEqual(result, { key, value: doc })
  assert.throws(() => recv.read(chunks[1]))
  assert.throws(() => new Reader().push(Buffer.from([255, 255, 255, 255]), () => {}))
})
test(
  '隔离 HOME 下的安装注册、MCP ↔ Unix socket ↔ Native Messaging ↔ 草稿库，含临时生成的 3.9 MB 封面',
  { timeout: 45000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'dl-'))
    const env = { ...process.env, HOME: home }
    const cli = (...args: string[]) =>
      execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8', timeout: 10000 })
    const installed = JSON.parse(cli('install'))
    assert.ok(installed.host.startsWith(home))
    assert.deepEqual(JSON.parse(readFileSync(installed.host, 'utf8')).allowed_origins, [origin])
    assert.equal(statSync(installed.runner).mode & 0o777, 0o700)
    const child = spawn(installed.runner, [origin], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    const homeSocket = join(home, '.draftlane/agent.sock')
    const errors: Buffer[] = []
    child.stderr.on('data', (d) => errors.push(d))
    const native = new Reader(),
      reader = new Reassembler()
    const db = await openLibrary(crypto.randomUUID()),
      library = new Library(db)
    const queue = new Queue(library, {
      account: async () => 'test',
      upload: async () => '33',
      create: async () => '777',
      cover: async () => {},
      verify: async () => '',
    })
    let parts = 0
    const client = new Client({ name: 'draftlane-offline-test', version: '1.0.0' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [script, 'mcp'],
      env: { HOME: home },
      stderr: 'pipe',
    })
    try {
      child.stdout.on('data', (buf) =>
        native.push(buf, (frame) => {
          if ('hello' in frame) return
          parts++
          const request = reader.read(frame)
          if (!request) return
          void wrap(() =>
            execute(library, queue, request.value, { owner: 'agent', active: true, agent: true }),
          ).then((reply) => {
            for (const f of frames(request.key, reply)) child.stdin.write(encodeNative(f))
          })
        }),
      )
      for (let i = 0; i < 120 && child.exitCode === null && !existsSync(homeSocket); i++) await pause(25)
      assert.ok(existsSync(homeSocket), 'Bridge failed: ' + Buffer.concat(errors).toString())
      assert.equal(statSync(homeSocket).mode & 0o077, 0)
      await client.connect(transport)
      assert.equal(statSync(homeSocket).mode & 0o777, 0o600)
      const declared = (await client.listTools()).tools
      assert.equal(declared.length, 23)
      assert.ok(declared.every((t) => t.inputSchema.type === 'object' && !/publish/i.test(t.name)))
      async function tool(name: string, args: Record<string, unknown> = {}) {
        const response = await client.callTool({ name, arguments: args })
        const text = (response.content as any[])[0].text
        assert.ok(!response.isError, text.slice(0, 400))
        return JSON.parse(text)
      }
      assert.equal((await tool('draftlane_status')).publishing, false)
      const fixture = join(home, 'examples')
      cpSync('examples', fixture, { recursive: true })
      writeFileSync(join(fixture, 'cover.png'), makeStressCover())
      const sent = await tool('draft_import_files', {
        files: [{ path: resolve(fixture, 'article.md') }, { path: resolve(fixture, 'post.txt') }],
      })
      assert.equal(sent.added, 2)
      assert.ok(parts > 40)
      const a = sent.items[0].draft,
        d = sent.items[1].draft
      const read = await tool('draft_get', { id: a.id })
      assert.equal(read.assets.length, 3)
      assert.ok(read.assets.every((f: any) => f.encodedSize && !f.data))
      const check = await tool('draft_validate', { id: d.id })
      assert.equal(check.weight, 462)
      const payload = await tool('draft_preview', { id: a.id })
      assert.equal(payload.blocks.length, 74)
      const updated = await tool('draft_update', { id: d.id, version: d.version, patch: { tags: ['MCP'] } })
      const pairs = [{ id: d.id, version: updated.version }]
      assert.equal((await tool('draft_list', { q: 'MCP' })).total, 1)
      const deleted = await tool('draft_delete', { items: pairs })
      const restored = await tool('draft_restore', {
        items: [{ id: d.id, version: deleted.items[0].version }],
      })
      assert.ok(!restored.items[0].trashed)
      assert.equal((await tool('draft_list')).total, 2)
      const batches = await tool('draft_validate_many', { items: [{ id: a.id, version: a.version }] })
      assert.equal(batches.ok, true)
      const archived = await tool('draft_export_zip', { items: [{ id: a.id, version: a.version }] })
      assert.ok(archived.path.startsWith(home) && statSync(archived.path).size > 3500000)
      const fresh = await tool('draft_create', { input: { kind: 'article', source: '# 试验\\n\\n新稿' } })
      const patched = await tool('draft_attach_files', {
        id: fresh.draft.id,
        version: 1,
        files: [{ path: resolve(fixture, 'flow.png'), role: 'append', caption: '示例' }],
      })
      const media = await tool('draft_get', { id: patched.id })
      assert.equal(media.assets.length, 1)
      assert.ok(media.source.includes('flow.png'))
      const gated = await client.callTool({
        name: 'sync_run',
        arguments: { token: crypto.randomUUID(), account: 'test' },
      })
      assert.equal(gated.isError, true)
      // Exercise the large reverse transport without putting a data URL in the model's context.
      const sock = createConnection(homeSocket)
      const result: Buffer[] = []
      sock.on('data', (data) => result.push(data))
      sock.write(JSON.stringify({ method: 'draft.get', params: { id: a.id, includeAssets: true } }) + '\n')
      await once(sock, 'end')
      assert.ok(Buffer.concat(result).length > 4700000)
      assert.equal(JSON.parse(Buffer.concat(result).toString()).result.source, read.source)
      assert.equal(Buffer.concat(errors).length, 0)
    } finally {
      await client.close().catch(() => {})
      if (child.exitCode === null) {
        child.stdin.end()
        await once(child, 'close').catch(() => {})
      }
      cli('uninstall')
      assert.ok(!existsSync(installed.host))
      rmSync(home, { recursive: true, force: true })
    }
  },
)
