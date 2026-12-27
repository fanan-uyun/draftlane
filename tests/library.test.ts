import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Library, openLibrary } from '../src/core/library.ts'
import { Queue, Declined, type Site } from '../src/core/sync.ts'
import { execute, type Context } from '../src/core/rpc.ts'
import { ref, type Input } from '../src/core/model.ts'
const post: Input = { kind: 'post', source: '草稿一' }
const article: Input = { kind: 'article', source: '# 测试\n\n这是正文' }
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRLEAAAAASUVORK5CYII='
const who = 'test_author'
async function setup(custom: Partial<Site> = {}) {
  const db = await openLibrary(crypto.randomUUID()),
    lib = new Library(db)
  const calls: string[] = []
  const site: Site = {
    account: async () => who,
    upload: async () => {
      calls.push('upload')
      return '9800'
    },
    create: async (_h, b) => {
      calls.push('content_state' in b ? 'article' : 'post')
      return '200000000000000000' + calls.length
    },
    cover: async () => {
      calls.push('cover')
    },
    verify: async () => {
      calls.push('verify')
      return ''
    },
    ...custom,
  }
  const queue = new Queue(lib, site)
  const ctx: Context = { owner: 'agent', active: true, agent: true, account: who }
  const rpc = (method: string, params: Record<string, unknown> = {}): Promise<any> =>
    execute(lib, queue, { method, params }, ctx)
  const create = async (...items: Input[]) => (await lib.import(items)).items.map((r) => r.draft)
  return { calls, db, lib, queue, ctx, rpc, create }
}
test('混合导入、查找、关键字、编辑版本冲突、复制与回收', async () => {
  const { lib, rpc } = await setup()
  const { items, skipped } = await lib.import([post, article, post])
  assert.equal(skipped, 1)
  assert.equal((await lib.list()).total, 2)
  const d = items[0].draft
  const patch = { ...ref(d), patch: { source: '更新后', tags: ['清单'] } }
  const h = await lib.update([patch])
  assert.equal(h.items[0].version, 2)
  await assert.rejects(lib.update([patch]), /版本/)
  const v2 = (await lib.list({ kind: 'post', q: '清单' })).items[0]
  assert.equal(v2.id, d.id)
  const copy = await rpc('draft.duplicate', ref(v2))
  await rpc('draft.delete', { items: [ref(copy.draft)] })
  const trash = await lib.list({ trashed: true })
  assert.equal(trash.total, 1)
  await rpc('draft.restore', { items: trash.items.map(ref) })
  assert.equal((await lib.list()).total, 3)
  await assert.rejects(rpc('local.purge', { confirmed: true, items: [ref(v2)] }), /不可用/)
  await assert.rejects(rpc('publish'), /不可用/)
  await assert.rejects(rpc('draft.update', { ...ref(v2), patch: { remote: { id: '2' } } }), /只允许/)
})
test('批量修改原子性、严格导入与并发写冲突', async () => {
  const { lib, create } = await setup()
  await assert.rejects(lib.import([article, { kind: 'article', source: 'oops' }], { strict: true }))
  assert.equal((await lib.list()).total, 0)
  const [a, b] = await create(post, article)
  await assert.rejects(
    lib.update([
      { ...ref(a), patch: { source: 'a' } },
      { id: b.id, version: 99, patch: { source: 'b' } },
    ]),
    /版本/,
  )
  assert.equal((await lib.get(a.id)).source, post.source)
  const results = await Promise.allSettled(
    ['A', 'B'].map((source) => lib.update([{ ...ref(a), patch: { source } }])),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
})
test('双类型批量建稿、检查授权、警告确认、一次性计划和相同内容拦截', async () => {
  const { ctx, create, rpc, calls, queue, lib } = await setup()
  const rows = await create(article, post)
  const p = await rpc('sync.plan', { account: '@Test_Author', items: rows.map(ref) })
  assert.ok(p.ready && p.warnings === 1)
  await assert.rejects(rpc('sync.run', p), /授权/)
  ctx.grantUntil = Date.now() + 3e4
  await assert.rejects(rpc('sync.run', p), /警告/)
  await assert.rejects(queue.start({ ...p, ackWarnings: true }, 'workbench'), /过期/)
  const j = await rpc('sync.run', { ...p, ackWarnings: true })
  await queue.running
  assert.deepEqual(calls, ['article', 'verify', 'post', 'verify'])
  assert.equal(
    (await queue.job(j.id)).items.every((r) => r.status === 'verified'),
    true,
  )
  assert.match((await lib.get(rows[0].id)).remote!.url, /articles\/edit\//)
  assert.match((await lib.get(rows[1].id)).remote!.url, /unsent\/drafts/)
  await assert.rejects(rpc('sync.run', { ...p, ackWarnings: true }), /过期/)
  const copy = (await lib.import([post], { allowDuplicate: true })).items[0].draft
  assert.equal((await queue.plan([ref(copy)], who, 'agent')).ready, false)
  await rpc('draft.update', { ...ref(rows[0]), patch: { source: '# 更新\n\n改文' } })
  assert.equal((await lib.get(rows[0].id)).status, 'local')
  await assert.rejects(queue.verify({ id: rows[0].id, version: 2 }), /修改/)
})
test('账号切换、过期计划或版本变化时无写入', async () => {
  const { queue, create, calls, lib } = await setup({ account: async () => 'other' })
  const [a] = await create(post)
  const p = await queue.plan([ref(a)], who, 'agent')
  await assert.rejects(queue.start(p, 'agent'), /账号/)
  queue.site.account = async () => who
  const p2 = await queue.plan([ref(a)], who, 'agent')
  queue.plans.get(p2.token)!.expires = 0
  await assert.rejects(queue.start(p2, 'agent'), /过期/)
  const p3 = await queue.plan([ref(a)], who, 'agent')
  await lib.update([{ ...ref(a), patch: { source: '修改' } }])
  await assert.rejects(queue.start(p3, 'agent'), /版本/)
  assert.equal(calls.length, 0)
})
test('写入结果丢失会锁定稿件、保留指纹、停止后续；Agent 无法解锁', async () => {
  let times = 0
  const { create, queue, lib, rpc } = await setup({
    create: async () => {
      times++
      throw new Error('连接中断')
    },
  })
  const [a, b] = await create(post, article)
  const p = await queue.plan([ref(a), ref(b)], who, 'agent')
  await queue.start({ ...p, ackWarnings: true }, 'agent')
  await queue.running
  assert.equal(times, 1)
  assert.equal((await lib.get(a.id)).status, 'uncertain')
  assert.equal((await lib.get(b.id)).status, 'local')
  await assert.rejects(rpc('local.resolve', { ...ref(a), confirmed: true }))
  await assert.rejects(lib.update([{ ...ref(a), patch: { source: '变动' } }]))
  assert.equal((await queue.plan([ref(a)], who, 'agent')).ready, false)
  const resolved = await queue.resolve(ref(a), true)
  assert.equal((await queue.plan([ref(resolved)], who, 'workbench')).ready, true)
})
test('封面设置失败保留唯一编号；不误报回读成功', async () => {
  const { queue, lib, create, calls } = await setup({
    cover: async () => {
      throw Error('封面失败')
    },
  })
  const [a] = await create({ ...article, assets: [{ path: 'cover.png', data: png }] })
  const p = await queue.plan([ref(a)], who, 'ui')
  await queue.start({ ...p, ackWarnings: true }, 'ui')
  await queue.running
  assert.deepEqual(calls, ['upload', 'article'])
  const d = await lib.get(a.id)
  assert.equal(d.status, 'partial')
  assert.ok(d.remote?.id)
  assert.equal((await queue.plan([ref(a)], who, 'ui')).ready, false)
  queue.site.verify = async () => '封面缺失'
  assert.equal((await queue.verify(ref(a))).status, 'saved')
  assert.equal(calls.filter((x) => x === 'article').length, 1)
})
test('X 明确拒绝的请求可以重新检查，回读不匹配另行标记', async () => {
  const { queue, create, lib } = await setup({
    create: async () => {
      throw new Declined('账号权限不足')
    },
  })
  const [a] = await create(post)
  await queue.start(await queue.plan([ref(a)], who, 'u'), 'u')
  await queue.running
  assert.equal((await lib.get(a.id)).status, 'error')
  queue.site.create = async () => '22'
  queue.site.verify = async () => '回读不一致'
  await queue.start(await queue.plan([ref(a)], who, 'u'), 'u')
  await queue.running
  assert.equal((await lib.get(a.id)).status, 'saved')
})
test('取消在途任务只停止后续稿件；重启恢复不会重放', async () => {
  const { queue, db, create, lib } = await setup()
  const gate = Promise.withResolvers<string>()
  queue.site.create = () => gate.promise
  const [a, b] = await create(post, { ...post, source: '另一份' })
  const p = await queue.plan([a, b].map(ref), who, 'u')
  const j = await queue.start(p, 'u')
  await queue.cancel(j.id)
  gate.resolve('51')
  await queue.running
  assert.equal((await lib.get(b.id)).status, 'local')
  const first = await lib.get(a.id)
  if (first.remote) assert.equal(first.remote.id, '51')
  const d = await lib.get(b.id)
  d.status = 'sending'
  d.job = 'interrupted'
  await lib.save([d])
  await db.put('jobs', {
    id: d.job,
    created: Date.now(),
    account: who,
    items: [{ name: b.name, id: b.id, status: 'sending', detail: '' }],
  })
  const resumed = new Queue(lib, queue.site)
  await resumed.recover()
  assert.equal((await lib.get(b.id)).status, 'uncertain')
  assert.ok((await resumed.job('interrupted')).done)
})
test('不能同步预检阻断的稿件，禁止 Agent 越权指令', async () => {
  const { ctx, create, rpc, calls } = await setup()
  const [a] = await create({ ...article, source: '# 缺图\n\n![](foo.png)' })
  assert.equal((await rpc('sync.plan', { items: [ref(a)], account: who })).ready, false)
  await assert.rejects(rpc('ui.grant', { enabled: true }))
  ctx.agent = false
  await assert.rejects(rpc('draft.list'))
  assert.deepEqual(calls, [])
})
test('缺建稿回执时仅查草稿列表一次，旧记录只读补回，账号不符不处理，不会重发', async () => {
  let writes = 0,
    reads = 0
  const { create, queue, rpc, lib, ctx } = await setup({
    create: async () => {
      writes++
      throw Error('无编号')
    },
    lookup: async () => {
      reads++
      return { state: 'missing', detail: '暂未找到' }
    },
  })
  const [a] = await create(post)
  const job = await queue.start(await queue.plan([ref(a)], who, 'ui'), 'ui')
  await queue.running
  assert.equal((await lib.get(a.id)).status, 'uncertain')
  assert.equal(reads, 1)
  ctx.account = 'another'
  await assert.rejects(rpc('sync.verify', ref(a)), /对应/)
  ctx.account = who
  queue.site.lookup = async () => ({ state: 'found', id: '1234', source: 'list' })
  await rpc('sync.verify', ref(a))
  assert.equal((await lib.get(a.id)).remote?.id, '1234')
  assert.equal((await queue.job(job.id)).items[0].status, 'verified')
  assert.equal((await queue.plan([ref(a)], who, 'ui')).ready, false)
  assert.equal(writes, 1)
})
test('X 已显示完整同文时保留存在证据，不伪造编号、解锁或重复创建', async () => {
  const { create, queue, lib } = await setup({
    create: async () => {
      throw Error('无编号')
    },
    lookup: async () => ({ state: 'found', source: 'page' }),
  })
  const [d] = await create(post)
  const j = await queue.start(await queue.plan([ref(d)], who, 'ui'), 'ui')
  await queue.running
  assert.equal((await queue.job(j.id)).items[0].status, 'present')
  assert.equal((await lib.get(d.id)).remote, undefined)
  await assert.rejects(queue.resolve(ref(d), true))
  assert.equal((await queue.plan([ref(d)], who, 'ui')).ready, false)
})
