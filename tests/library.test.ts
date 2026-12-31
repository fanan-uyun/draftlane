import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Library,
  openLibrary,
  mediaDenied,
  draftMediaDenied,
  pastRestriction,
  type Job,
} from '../src/core/library.ts'
import { Queue, Declined, AcceptedWithoutId, type Site } from '../src/core/sync.ts'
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
  assert.equal((await lib.list({ folder: 'drafts' })).total, 0)
  assert.equal((await lib.list({ folder: 'created' })).total, 2)
  await assert.rejects(rpc('sync.run', { ...p, ackWarnings: true }), /过期/)
  const copy = (await lib.import([post], { allowDuplicate: true })).items[0].draft
  assert.equal((await queue.plan([ref(copy)], who, 'agent')).ready, false)
  await rpc('draft.update', { ...ref(rows[0]), patch: { source: '# 更新\n\n改文' } })
  assert.equal((await lib.get(rows[0].id)).status, 'local')
  assert.deepEqual((await lib.list({ folder: 'drafts' })).counts, { drafts: 2, created: 1 })
  await assert.rejects(queue.verify({ id: rows[0].id, version: 2 }), /修改/)
})
test('历史记录按当前状态自动分目录，先分组再分页，恢复时回到原目录', async () => {
  const { create, rpc, lib, calls } = await setup()
  const pending = ['local', 'queued', 'sending', 'error', 'uncertain'] as const
  const created = ['saved', 'partial', 'verified', 'present', 'confirmed'] as const
  const statuses = [...pending, ...created]
  const rows = await create(
    ...statuses.map((status, i) => ({
      kind: i % 2 ? ('article' as const) : ('post' as const),
      source: '测试 ' + status,
    })),
  )
  const docs = await Promise.all(rows.map((row) => lib.get(row.id)))
  for (const [i, d] of docs.entries()) {
    d.status = statuses[i]
    d.updated = 100 - i
  }
  await lib.save(docs)
  const all = await lib.list()
  assert.equal(all.total, 10)
  assert.deepEqual(all.counts, { drafts: 5, created: 5 })
  for (const [folder, expected] of [
    ['drafts', pending],
    ['created', created],
  ] as const) {
    const result = await lib.list({ folder })
    assert.deepEqual(
      result.items.map((h) => h.status),
      expected,
    )
    const page = await lib.list({ folder, limit: 1, offset: 2 })
    assert.equal(page.total, 5)
    assert.equal(page.items[0].status, expected[2])
  }
  assert.equal((await lib.list({ folder: 'created', kind: 'article', q: 'saved' })).total, 1)
  assert.equal((await lib.list({ folder: 'drafts', status: 'saved' })).total, 0)
  await assert.rejects(rpc('draft.list', { folder: 'other' }), /无效/)
  const item = rows.at(-1)!
  await lib.move([ref(item)], true)
  const bin = await lib.list({ trashed: true })
  assert.deepEqual(bin.counts, { drafts: 5, created: 4 })
  assert.equal(bin.total, 1)
  await lib.move([ref(bin.items[0])], false)
  assert.equal((await lib.list({ folder: 'created' })).items[0].id, item.id)
  assert.deepEqual(calls, [])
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
  const job = await queue.start({ ...p, ackWarnings: true }, 'agent')
  await queue.running
  assert.equal(times, 1)
  assert.equal((await lib.get(a.id)).status, 'uncertain')
  assert.equal((await lib.get(b.id)).status, 'local')
  await assert.rejects(rpc('local.resolve', { ...ref(a), confirmed: true }))
  await assert.rejects(lib.update([{ ...ref(a), patch: { source: '变动' } }]))
  assert.equal((await queue.plan([ref(a)], who, 'agent')).ready, false)
  const resolved = await queue.resolve(ref(a), job.id, who, 'missing')
  const updated = await queue.job(job.id)
  assert.equal(updated.items[0].status, 'local')
  assert.match(updated.items[0].steps!.at(-1)!.detail, /手动确认.*未建稿/)
  assert.equal(updated.items[1].status, 'local')
  assert.equal(resolved.version, a.version + 1)
  assert.equal((await queue.plan([ref(resolved)], who, 'workbench')).ready, true)
  assert.equal(times, 1)
})
test('手动确认保存只更新原任务，保留防重发记录，拒绝错账号、旧版本、Agent 和重复确认', async () => {
  let writes = 0
  const { create, queue, lib, ctx, rpc, db } = await setup({
    create: async () => {
      writes++
      throw Error('无编号')
    },
  })
  const [a] = await create(post)
  const job = await queue.start(await queue.plan([ref(a)], who, 'ui'), 'ui')
  await queue.running
  const args = { ...ref(a), confirmed: true, outcome: 'saved', account: who, job: job.id }
  const resolve = (overrides = {}) => rpc('local.resolve', { ...args, ...overrides })
  await assert.rejects(resolve(), /不可用/)
  await assert.rejects(resolve({ outcome: 'missing' }), /不可用/)
  ctx.owner = 'workbench'
  await assert.rejects(resolve({ job: 'stale' }), /当前待确认/)
  await assert.rejects(resolve({ outcome: 'unknown' }), /请选择/)
  await assert.rejects(resolve({ confirmed: false }), /不可用/)
  await assert.rejects(resolve({ version: 0 }), /版本/)
  ctx.account = 'other'
  await assert.rejects(resolve(), /账号/)
  ctx.account = undefined
  await assert.rejects(resolve({ account: 'other' }), /原同步账号/)
  const results = await Promise.allSettled([resolve(), resolve({ outcome: 'missing' })])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  const d = await lib.get(a.id)
  const row = (await queue.job(job.id)).items[0]
  assert.equal(d.status, 'confirmed')
  assert.equal((await db.get('headers', a.id))!.status, d.status)
  assert.equal(d.remote, undefined)
  assert.equal(row.remote, undefined)
  assert.equal(row.status, d.status)
  assert.match(row.detail, /已手动确认.*未取得编号/)
  assert.equal(row.steps!.at(-1)!.detail, d.history[0].detail)
  assert.equal((await queue.plan([ref(d)], who, 'ui')).ready, false)
  const copy = await rpc('draft.duplicate', ref(d))
  assert.equal((await queue.plan([ref(copy.draft)], who, 'ui')).ready, false)
  await assert.rejects(resolve({ version: d.version, outcome: 'missing' }))
  assert.equal(writes, 1)
})
test('已确认的帖子可只读补查编号，查无结果或仍缺编号时保留原手动确认', async () => {
  const { create, queue, lib, rpc, calls } = await setup({
    create: async () => {
      throw Error('无编号')
    },
    lookup: async () => ({ state: 'missing', detail: '列表延迟' }),
  })
  const [d] = await create(post)
  const job = await queue.start(await queue.plan([ref(d)], who, 'ui'), 'ui')
  await queue.running
  const confirmed = await queue.resolve(ref(d), job.id, who, 'saved')
  const lookup = () => rpc('sync.verify', { ...ref(confirmed), job: job.id })
  const original = await queue.job(job.id)
  await assert.rejects(lookup(), /列表延迟.*保留/)
  queue.site.lookup = async () => ({ state: 'found', source: 'page' })
  await assert.rejects(lookup(), /仍未取得编号/)
  assert.deepEqual(await queue.job(job.id), original)
  assert.equal((await lib.get(d.id)).status, 'confirmed')
  queue.site.lookup = async () => ({ state: 'found', source: 'list', id: '3421' })
  const result = await lookup()
  assert.equal(result.status, 'verified')
  assert.equal(result.remote.id, '3421')
  const updated = (await queue.job(job.id)).items[0]
  assert.equal(updated.remote?.id, '3421')
  assert.equal(updated.steps!.at(-2)?.status, 'confirmed')
  assert.deepEqual(calls, [])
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
  const confirmed = await resumed.resolve(ref(b), 'interrupted', who, 'saved')
  assert.equal(confirmed.status, 'confirmed')
  assert.equal((await resumed.job('interrupted')).items[0].steps?.at(-1)?.status, 'confirmed')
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
test('帖子建稿被 226 拒绝后停止批次，不补查或重试。复制和人工确认仅限未改动的本次稿件', async () => {
  const ops: string[] = []
  const { queue, create, lib, rpc, ctx, db } = await setup({
    create: async () => {
      ops.push('create')
      throw new Declined('X 拒绝 226', 226)
    },
    lookup: async () => {
      ops.push('lookup')
      return { state: 'found', id: '123', source: 'list' }
    },
  })
  const [a, b] = await create({ ...post, source: '**原帖**', format: 'markdown' }, post)
  const plan = await queue.plan([ref(a), ref(b)], who, 'ui')
  const j = await queue.start({ ...plan, ackWarnings: true }, 'ui')
  await queue.running
  const rows = (await queue.job(j.id)).items
  assert.deepEqual(
    rows.map((row) => row.status),
    ['error', 'local'],
  )
  assert.equal(rows[0].blockedCode, 226)
  assert.equal(await db.count('receipts'), 0)
  const args = { id: a.id, job: j.id }
  await assert.rejects(rpc('local.recoveryText', args), /不可用/)
  ctx.owner = 'workbench'
  assert.equal((await rpc('local.recoveryText', args)).text, '原帖')
  await assert.rejects(rpc('local.recoveryText', { ...args, id: b.id }))
  await lib.update([{ ...ref(a), patch: { source: '已修改' } }])
  await assert.rejects(rpc('local.recoveryText', args))
  await assert.rejects(queue.resolve(ref(await lib.get(a.id)), j.id, who, 'saved'))
  assert.deepEqual(ops, ['create'])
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
  await assert.rejects(queue.resolve(ref(d), j.id, who, 'missing'))
  assert.equal((await queue.plan([ref(d)], who, 'ui')).ready, false)
})

test('旧批次手动确认首条后，仅可由原账号在工作台继续未提交的四份', async () => {
  let writes = 0
  const { db, lib, queue, rpc, ctx, create } = await setup({
    create: async () => {
      if (++writes === 1) throw new Error('无编号')
      return '9000' + writes
    },
    lookup: async () => ({ state: 'unknown', detail: '列表无法识别' }),
  })
  const rows = await create(
    ...Array.from({ length: 5 }, (_, i) => ({ ...post, source: '长帖测试段落 '.repeat(60) + i })),
  )
  ctx.grantUntil = Date.now() + 30000
  const plan = await rpc('sync.plan', { account: who, items: rows.map(ref) })
  assert.equal(plan.warnings, 5)
  const { id } = await rpc('sync.run', { ...plan, ackWarnings: true })
  await queue.running
  assert.equal(writes, 1)
  const old = await queue.job(id)
  for (const row of old.items) {
    delete row.skipped
    delete row.sourceHash
  }
  await db.put('jobs', old)
  assert.equal(await lib.hasLongPostHistory(who), false)
  await queue.resolve(ref(rows[0]), id, who, 'saved')
  assert.equal(await lib.hasLongPostHistory(who), true)
  assert.equal(await lib.hasLongPostHistory('different'), false)
  assert.equal((await rpc('sync.get', { id })).remaining, 4)
  await assert.rejects(rpc('local.planRemaining', { id }), /不可用/)
  ctx.owner = 'workbench'
  ctx.account = 'different'
  await assert.rejects(rpc('local.planRemaining', { id }), /原批次账号/)
  ctx.account = who
  ctx.longPosts = true
  const next = await rpc('local.planRemaining', { id })
  assert.deepEqual(
    next.rows.map((r: any) => r.id),
    rows.slice(1).map((r) => r.id),
  )
  assert.equal(next.warnings, 0)
  assert.ok(next.ready)
  assert.ok((await rpc('draft.list')).items.every((h: any) => h.warnings === 0))
  assert.ok((await lib.list()).items.every((h) => h.warnings === 1))
  assert.equal((await rpc('draft.validate', { input: { ...post, source: '长'.repeat(13000) } })).ok, false)
  assert.equal(writes, 1)
  await rpc('sync.run', next)
  await queue.running
  assert.equal(writes, 5)
  assert.equal((await rpc('sync.get', { id })).remaining, 0)
  await assert.rejects(rpc('local.planRemaining', { id }), /没有仍可继续/)
  assert.equal((await lib.get(rows[0].id)).status, 'confirmed')
})
test('缺编号继续仅限勾选的工作台批次，拒绝、断线、歧义和回读异常仍停止', async () => {
  for (const mode of [
    'opt-in',
    'default',
    'agent',
    'network',
    'rejected',
    'lookup-error',
    'multiple',
    'unrecognized',
  ]) {
    let writes = 0
    const { queue, rpc, ctx, create, lib } = await setup({
      create: async () => {
        writes++
        if (mode === 'network') throw Error('连接中断')
        if (mode === 'rejected') throw new Declined('拒绝', 226)
        throw new AcceptedWithoutId('受理但无编号')
      },
      lookup: async () => {
        if (mode === 'lookup-error') throw Error('无法读取')
        if (mode === 'multiple') return { state: 'multiple', detail: '多条同文' }
        if (mode === 'unrecognized') return { state: 'unknown', listRead: true, detail: '未识别列表' }
        return { state: 'missing', detail: '未匹配' }
      },
    })
    ctx.owner = mode === 'agent' ? 'agent' : 'workbench'
    ctx.grantUntil = Date.now() + 30000
    const rows = await create(post, { ...post, source: '第二份' })
    const p = await rpc('sync.plan', { items: rows.map(ref), account: who })
    const { id } = await rpc('sync.run', { ...p, continueAccepted: mode !== 'default' })
    await queue.running
    const j = await rpc('sync.get', { id })
    const proceed = ['opt-in', 'unrecognized'].includes(mode)
    assert.equal(writes, proceed ? 2 : 1, mode)
    assert.equal(j.remaining, proceed ? 0 : 1, mode)
    assert.equal(j.items[0].status, mode === 'rejected' ? 'error' : 'uncertain', mode)
    if (mode === 'default') {
      const next = await rpc('local.planRemaining', { id })
      await lib.update([{ ...ref(rows[1]), patch: { source: '改过的内容' } }])
      assert.equal((await rpc('sync.get', { id })).remaining, 0)
      await assert.rejects(rpc('sync.run', next))
      assert.equal(writes, 1)
    }
  }
})

test('历史上传 403 识别要求明确上传步骤，不把建稿或上传后的错误标成未发起建稿', () => {
  const detail = 'X 拒绝访问 (403)。请确认登录和账号权限，或在 X 完成验证。'
  const row: Job['items'][number] = {
    id: 'post',
    name: '示例',
    status: 'error',
    detail,
    steps: [
      { status: 'queued', detail: '已核对账号', at: 1 },
      { status: 'queued', detail: '正在上传图片 1 / 1 · example.png', at: 2 },
      { status: 'error', detail, at: 3 },
    ],
  }
  assert.equal(mediaDenied(row), true)
  assert.equal(mediaDenied({ ...row, steps: undefined }), false)
  assert.equal(mediaDenied({ ...row, status: 'partial' }), false)
  assert.equal(mediaDenied({ ...row, detail: 'X 未通过会话核验（403）' }), false)
  row.steps!.splice(2, 0, { status: 'sending', detail: '正在创建 X 草稿', at: 3 })
  assert.equal(mediaDenied(row), false)
})

test('旧上传 403 只检查同账号的原稿，旧批次显示后续手动确认，确认前不发请求', async () => {
  let uploads = 0
  const { queue, rpc, ctx, create, lib, db } = await setup({
    upload: async (_account, _asset, routing) => {
      if (++uploads === 1) throw new Declined('X 拒绝访问 (403)。请确认登录和账号权限，或在 X 完成验证。')
      assert.equal(routing?.requirePage, true)
      routing?.selected('page')
      return '9901'
    },
    create: async () => {
      if (uploads === 1) throw new Error('缺少编号')
      return '9902'
    },
  })
  const [a, b] = await create(
    { ...post, source: '有图\n\n![示例](one.png)', assets: [{ path: 'one.png', data: png }] },
    post,
  )
  const first = await queue.start(
    { ...(await queue.plan([a, b].map(ref), who, 'ui')), ackWarnings: true },
    'ui',
  )
  await queue.running
  const original = await queue.job(first.id)
  delete original.items[0].sourceHash
  await db.put('jobs', original)
  const args = { job: first.id, id: a.id }
  assert.ok(draftMediaDenied(await lib.get(a.id)))
  assert.equal((await rpc('sync.get', { id: first.id })).items[0].canReviewMedia, true)
  await assert.rejects(rpc('local.planMedia', args), /不可用/)
  ctx.owner = 'workbench'
  ctx.connection = { phase: 'ready', via: 'viewer', mediaRoute: 'background', checked: Date.now() }
  await assert.rejects(rpc('local.planMedia', args), /X 首页/)
  ctx.connection.mediaRoute = 'page'
  ctx.account = 'other'
  await assert.rejects(rpc('local.planMedia', args), /原批次账号/)
  ctx.account = who
  await assert.rejects(rpc('local.planMedia', { ...args, id: b.id }), /已处理/)
  const next = await rpc('local.planRemaining', { id: first.id })
  assert.deepEqual(
    next.rows.map((r: any) => r.id),
    [b.id],
  )
  const separate = await rpc('sync.run', next)
  await queue.running
  await queue.resolve(ref(b), separate.id, who, 'saved')
  const old = await rpc('sync.get', { id: first.id })
  assert.equal(old.items[1].laterSaved, 'confirmed')
  assert.equal(old.items[1].status, 'local')
  assert.equal(old.remaining, 0)
  const plan = await rpc('local.planMedia', args)
  assert.equal(plan.ready, true)
  assert.equal(plan.mediaReview, true)
  assert.deepEqual(
    plan.rows.map((r: any) => r.id),
    [a.id],
  )
  assert.equal(uploads, 1)
  const other = await rpc('local.planMedia', args)
  await assert.rejects(rpc('sync.run', plan), /预检警告/)
  await rpc('sync.run', { ...plan, ackWarnings: true })
  await queue.running
  assert.equal((await lib.get(a.id)).status, 'verified')
  assert.equal((await lib.get(b.id)).status, 'confirmed')
  assert.equal((await rpc('sync.get', { id: first.id })).items[0].canReviewMedia, false)
  assert.equal((await rpc('sync.get', { id: first.id })).items[0].laterSaved, 'verified')
  await assert.rejects(rpc('local.planMedia', args))
  await assert.rejects(rpc('sync.run', { ...other, ackWarnings: true }), /状态有变/)
  assert.equal(uploads, 2)
})

test('图片复检拦截篡改的指纹和后续版本，建稿阶段 403 不提供上传复检', async () => {
  for (const phase of ['create', 'upload']) {
    const denied = async () => {
      throw new Declined('X 拒绝访问 (403)。')
    }
    const { queue, rpc, ctx, create, lib, db } = await setup({ [phase]: denied })
    ctx.owner = 'workbench'
    ctx.connection = { phase: 'ready', mediaRoute: 'page', checked: Date.now() }
    const [d] = await create({
      ...post,
      source: '文本\n\n![图](abc.png)',
      assets: [{ path: 'abc.png', data: png }],
    })
    const j = await queue.start({ ...(await queue.plan([ref(d)], who, 'ui')), ackWarnings: true }, 'ui')
    await queue.running
    const args = { job: j.id, id: d.id }
    if (phase === 'create') {
      assert.equal(draftMediaDenied(await lib.get(d.id)), false)
      await assert.rejects(rpc('local.planMedia', args))
      continue
    }
    const p = await rpc('local.planMedia', args)
    const job = await queue.job(j.id)
    job.items[0].syncHash = 'changed'
    await db.put('jobs', job)
    assert.equal((await rpc('local.planMedia', args)).ready, false)
    await lib.update([{ ...ref(d), patch: { source: '已更改' } }])
    await assert.rejects(rpc('local.planMedia', args))
    await assert.rejects(rpc('sync.run', { ...p, ackWarnings: true }), /版本/)
  }
})

test('已上传图片后建稿 344 立即停止批次，不回读、不误标媒体拒绝。旧记录保持待核对', async () => {
  let writes = 0,
    reads = 0
  const { queue, create, ctx, rpc, lib } = await setup({
    create: async () => {
      writes++
      throw new Declined('X 暂时限制了本次请求（344）。', 344)
    },
    lookup: async () => {
      reads++
      return { state: 'missing', detail: '无匹配' }
    },
  })
  const rows = await create(
    { ...post, source: '样例', attachments: ['one.png'], assets: [{ path: 'one.png', data: png }] },
    article,
  )
  ctx.owner = 'workbench'
  const p = await rpc('sync.plan', { items: rows.map(ref), account: who })
  const j = await rpc('sync.run', { ...p, ackWarnings: true, continueAccepted: true })
  await queue.running
  const job = await queue.job(j.id)
  assert.equal(writes, 1)
  assert.equal(reads, 0)
  assert.equal(job.items[0].blockedCode, 344)
  assert.equal(job.items[0].status, 'error')
  assert.equal(mediaDenied(job.items[0]), false)
  assert.equal(job.items[1].status, 'local')
  assert.equal((await lib.get(rows[0].id)).remote, undefined)
  assert.equal(
    pastRestriction([
      { detail: '本次没有完全匹配' },
      { detail: 'X 返回协议错误 344。请检查网页接口兼容性。' },
    ]),
    344,
  )
  assert.equal(
    pastRestriction([{ detail: '等待写入 X 草稿' }, { detail: 'X 返回协议错误 344。' }]),
    undefined,
  )
})
