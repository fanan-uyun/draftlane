import { homedir, endianness } from 'node:os'
import {
  mkdirSync,
  chmodSync,
  lstatSync,
  writeFileSync,
  existsSync,
  readFileSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createConnection, createServer, type Socket } from 'node:net'
import { HOST, ensure, describe, type RequestMsg, type ResponseMsg } from '../core/model.ts'
import { frames, Reassembler, WIRE_LIMIT, type Frame } from '../core/framing.ts'
import identity from '../../assets/identity.json' with { type: 'json' }

const extension = 'chrome-extension://' + identity.id + '/'
export const home = join(homedir(), '.draftlane')
export const endpoint = join(home, 'agent.sock')
const little = endianness() === 'LE'
const nativeLimit = 1024 * 1024
function privateDir() {
  ensure(process.platform !== 'win32', '当前桥接器支持 macOS 及 Linux')
  mkdirSync(home, { mode: 0o700, recursive: true })
  const st = lstatSync(home)
  ensure(st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid!(), '本机桥接目录不安全')
  chmodSync(home, 0o700)
  ensure(Buffer.byteLength(endpoint) < 103, '本机用户目录路径过长，无法创建通信套接字')
}
const quote = (v: string) => "'" + v.replaceAll("'", "'\\''") + "'"
function chromeDir() {
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts')
  return join(homedir(), '.config', 'google-chrome', 'NativeMessagingHosts')
}
export function install(dry = false) {
  const runner = join(home, 'native-host')
  const file = join(chromeDir(), HOST + '.json')
  const agent = resolve(process.argv[1])
  const manifest = {
    name: HOST,
    description: 'Draftlane local drafts bridge',
    type: 'stdio',
    path: runner,
    allowed_origins: [extension],
  }
  if (!dry) {
    privateDir()
    mkdirSync(dirname(file), { recursive: true })
    if (existsSync(file)) {
      const old = JSON.parse(readFileSync(file, 'utf8'))
      ensure(
        old.name === HOST && old.path === runner && !lstatSync(file).isSymbolicLink(),
        '同名主机配置来自其他位置，已停止。',
      )
    }
    if (existsSync(runner))
      ensure(
        lstatSync(runner).isFile() && readFileSync(runner, 'utf8').startsWith('#!/bin/sh\n# Draftlane\n'),
        '同名启动文件已存在。',
      )
    writeFileSync(
      runner,
      '#!/bin/sh\n# Draftlane\nexec ' + quote(process.execPath) + ' ' + quote(agent) + ' native "$@"\n',
      { mode: 0o700 },
    )
    chmodSync(runner, 0o700)
    writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  }
  return {
    dryRun: dry,
    extension: identity.id,
    host: file,
    runner,
    commands: { command: process.execPath, args: [agent, 'mcp'] },
  }
}
export function uninstall() {
  const file = join(chromeDir(), HOST + '.json'),
    runner = join(home, 'native-host')
  if (existsSync(file)) {
    const old = JSON.parse(readFileSync(file, 'utf8'))
    ensure(old.name === HOST && old.path === runner && lstatSync(file).isFile(), '无法识别原配置。')
    unlinkSync(file)
  }
  if (
    existsSync(runner) &&
    lstatSync(runner).isFile() &&
    readFileSync(runner, 'utf8').startsWith('#!/bin/sh\n# Draftlane\n')
  )
    unlinkSync(runner)
  return { removed: true, localLibrary: '浏览器内的草稿未改动。' }
}
export function encodeNative(frame: Frame | { hello: 'draftlane'; version: number }) {
  const bytes = Buffer.from(JSON.stringify(frame))
  ensure(bytes.length < nativeLimit, '单个通信帧超过限制。')
  const head = Buffer.alloc(4)
  if (little) head.writeUInt32LE(bytes.length)
  else head.writeUInt32BE(bytes.length)
  return Buffer.concat([head, bytes])
}
export class Reader {
  buffer = Buffer.alloc(0)
  push(chunk: Buffer, cb: (frame: Frame) => void) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 4) {
      const len = little ? this.buffer.readUInt32LE() : this.buffer.readUInt32BE()
      ensure(len > 0 && len < nativeLimit, '无效的本地消息长度。')
      if (this.buffer.length < 4 + len) break
      cb(JSON.parse(this.buffer.subarray(4, len + 4).toString('utf8')))
      this.buffer = this.buffer.subarray(4 + len)
    }
  }
}
function oneLine(socket: Socket, action: (value: any) => void, onError: (e: unknown) => void) {
  let value = '',
    done = false
  socket.setEncoding('utf8')
  socket.setTimeout(120000, () => socket.destroy(new Error('连接超时')))
  socket.on('data', (s: string) => {
    if (done) return
    try {
      value += s
      ensure(value.length <= WIRE_LIMIT + 1, '通信内容过大。')
      const end = value.indexOf('\n')
      if (end >= 0) {
        done = true
        action(JSON.parse(value.slice(0, end)))
        value = ''
      }
    } catch (e) {
      done = true
      onError(e)
    }
  })
  socket.on('error', onError)
  socket.on('end', () => {
    if (!done) onError(new Error('连接提前断开，请先检查操作结果。'))
  })
}
function stale() {
  if (!existsSync(endpoint)) return Promise.resolve()
  const st = lstatSync(endpoint)
  ensure(st.isSocket() && st.uid === process.getuid!(), '本机通信文件不属于当前用户。')
  return new Promise<void>((resolve, reject) => {
    const s = createConnection(endpoint)
    s.on('connect', () => {
      s.destroy()
      reject(new Error('另一个 Chrome 个人资料已连接，请先断开该连接。'))
    })
    s.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code !== 'ECONNREFUSED' && e.code !== 'ENOENT') return reject(e)
      try {
        if (existsSync(endpoint) && lstatSync(endpoint).ino === st.ino) unlinkSync(endpoint)
        resolve()
      } catch (e) {
        reject(e)
      }
    })
  })
}
export async function host(origin: string) {
  ensure(origin === extension, '只允许已登记的稿屿扩展连接。')
  process.umask(0o077)
  privateDir()
  await stale()
  const pending = new Map<string, Socket>(),
    reader = new Reader(),
    incoming = new Reassembler()
  const server = createServer((socket) => {
    const key = crypto.randomUUID()
    const fail = (e: unknown) => {
      if (!socket.destroyed) socket.end(JSON.stringify({ ok: false, error: describe(e) }) + '\n')
    }
    socket.on('close', () => pending.delete(key))
    oneLine(
      socket,
      (request) => {
        ensure(pending.size < 12, '同时连接过多')
        ensure(typeof request?.method === 'string' && request.method.length <= 60, '无效的命令')
        pending.set(key, socket)
        for (const f of frames(key, request)) process.stdout.write(encodeNative(f))
      },
      fail,
    )
  })
  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error('本地通信不可用 ' + String(e.code))
    process.exit(1)
  })
  const mask = process.umask(0o177)
  server.listen(endpoint, () => {
    chmodSync(endpoint, 0o600)
    process.umask(mask)
    process.stdout.write(encodeNative({ hello: 'draftlane', version: 1 }))
  })
  process.stdin.on('data', (chunk) => {
    try {
      reader.push(chunk, (frame) => {
        const packet = incoming.read(frame)
        if (!packet) return
        const socket = pending.get(packet.key)
        if (socket && !socket.destroyed) socket.end(JSON.stringify(packet.value) + '\n')
        pending.delete(packet.key)
      })
    } catch {
      process.exit(1)
    }
  })
  function end() {
    for (const s of pending.values()) s.destroy()
    server.close(() => process.exit(0))
  }
  process.stdin.on('end', end)
  process.on('SIGTERM', end)
}
export async function call(request: RequestMsg): Promise<any> {
  const raw = JSON.stringify(request)
  ensure(raw.length <= WIRE_LIMIT, '本次请求过大，请拆分。')
  if (existsSync(endpoint)) {
    const st = lstatSync(endpoint),
      dir = lstatSync(home)
    ensure(
      dir.isDirectory() &&
        dir.uid === process.getuid!() &&
        (dir.mode & 0o077) === 0 &&
        st.isSocket() &&
        st.uid === process.getuid!(),
      '请检查桥接目录权限。',
    )
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint)
    socket.on('connect', () => socket.write(raw + '\n'))
    oneLine(
      socket,
      (reply: ResponseMsg) => {
        socket.destroy()
        if (reply?.ok) resolve(reply.result)
        else reject(new Error(reply?.error || '扩展没有返回有效结果。'))
      },
      () => {
        socket.destroy()
        reject(
          new Error(
            '未连接到稿屿或请求中断。请启动 Chrome，开启 Agent 连接并检查状态，写入前先查询是否已完成。',
          ),
        )
      },
    )
  })
}
