import { create } from 'zustand'
import { pack, unpack } from './frame'
import { nonce, proof } from './hmac'

/**
 * The connection to FlowState's bridge (crates/mcp), the program Claude Code starts. The window
 * looks for bridges on a few local ports, proves that it knows the connection code, lets the bridge
 * prove the same, and then runs the tool calls the bridge passes on.
 */
export const LINK_VERSION = 1
export const PORTS = [47615, 47616, 47617, 47618, 47619, 47620]
/** How often ports without a bridge are tried (ms). */
const RETRY = 4000
/** A bridge that refused the code or the version is left alone this long. */
const RETRY_REFUSED = 30_000

/**
 * Call `f` every `ms`. A worker keeps the time, since browsers slow the timers of a covered window
 * to once a minute, and FlowState is usually behind the terminal when Claude Code starts.
 */
function every(ms: number, f: () => void): () => void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`]))
    const w = new Worker(url)
    URL.revokeObjectURL(url)
    w.onmessage = f
    return () => w.terminate()
  } catch {
    const t = setInterval(f, ms)
    return () => clearInterval(t)
  }
}

/** One part of a tool's answer, as MCP has them. */
export type Content =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

export interface BridgeFile {
  path: string
  name: string
  size: number
}

/** What a tool may use while it runs. */
export interface ToolContext {
  /** Aborted when Claude Code cancels the call. */
  signal: AbortSignal
  progress(fraction: number, message: string): void
  /** The files behind paths (a folder: its FCS files). */
  list(paths: string[]): Promise<BridgeFile[]>
  read(file: BridgeFile): Promise<File>
  /** Returns the full path written. */
  write(path: string, data: Uint8Array | string, overwrite: boolean): Promise<string>
}

export interface LinkOptions {
  code: string
  /** What this window is called to Claude. */
  id: string
  /** What the window tells about itself. */
  state: () => unknown
  run: (name: string, args: unknown, ctx: ToolContext) => Promise<Content[]>
}

interface LinkStatus {
  /** Bridges (Claude Code sessions) connected now. */
  connected: number
  /** Why the last bridge that answered could not be used. */
  problem: string | null
  /** The tools running now, newest last. */
  running: { key: string; name: string }[]
}
export const useLinkStatus = create<LinkStatus>(() => ({
  connected: 0,
  problem: null,
  running: [],
}))

const CHUNK = 4 * 1024 * 1024
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

interface Conn {
  ws: WebSocket
  ready: boolean
}

type FileReply = { ok: Record<string, unknown>; data: Uint8Array<ArrayBuffer> }

export class Link {
  private conns = new Map<number, Conn>()
  private notBefore = new Map<number, number>()
  private quit: (() => void) | undefined

  constructor(private o: LinkOptions) {}

  start(): void {
    this.quit = every(RETRY, () => this.look())
    this.look()
  }

  stop(): void {
    this.quit?.()
    this.quit = undefined
    for (const c of this.conns.values()) c.ws.close()
    this.conns.clear()
    useLinkStatus.setState({ connected: 0, problem: null })
  }

  /** The window's name, file or number of samples changed. */
  announce(): void {
    for (const c of this.conns.values())
      if (c.ready) c.ws.send(JSON.stringify({ t: 'state', state: this.o.state() }))
  }

  private count(): void {
    if (!this.quit) return
    useLinkStatus.setState({
      connected: [...this.conns.values()].filter((c) => c.ready).length,
    })
  }

  private look(): void {
    for (const port of PORTS)
      if (!this.conns.has(port) && Date.now() >= (this.notBefore.get(port) ?? 0)) this.connect(port)
  }

  private refuse(port: number, ws: WebSocket, problem: string): void {
    this.notBefore.set(port, Date.now() + RETRY_REFUSED)
    useLinkStatus.setState({ problem })
    ws.close()
  }

  private connect(port: number): void {
    let ws: WebSocket
    try {
      ws = new WebSocket(`ws://127.0.0.1:${port}`)
    } catch {
      return
    }
    ws.binaryType = 'arraybuffer'
    const conn: Conn = { ws, ready: false }
    this.conns.set(port, conn)
    const mine = nonce()
    const calls = new Map<number, AbortController>()
    const files = new Map<number, { ok: (r: FileReply) => void; fail: (e: Error) => void }>()
    let proved = false
    let fileId = 0

    const send = (v: unknown) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(v))
    }
    const file = (req: Record<string, unknown>, data?: Uint8Array): Promise<FileReply> =>
      new Promise((ok, fail) => {
        if (ws.readyState !== WebSocket.OPEN) return fail(new Error('Claude Code has disconnected'))
        const id = ++fileId
        files.set(id, { ok, fail })
        const m = { t: 'file', id, ...req }
        ws.send(data ? pack(m, data) : JSON.stringify(m))
      })

    const call = async (id: number, name: string, args: unknown) => {
      const abort = new AbortController()
      calls.set(id, abort)
      const key = `${port}:${id}`
      useLinkStatus.setState((s) => ({ running: [...s.running, { key, name }] }))
      const ctx: ToolContext = {
        signal: abort.signal,
        progress: (value, message) => send({ t: 'progress', id, value, message }),
        list: async (paths) => (await file({ op: 'list', paths })).ok.files as BridgeFile[],
        read: async (f) => {
          const parts: Uint8Array<ArrayBuffer>[] = []
          for (let offset = 0; offset < f.size; ) {
            abort.signal.throwIfAborted()
            const { data } = await file({ op: 'read', path: f.path, offset })
            if (data.length === 0) throw new Error(`${f.name} ended early while it was read`)
            parts.push(data)
            offset += data.length
          }
          return new File(parts, f.name)
        },
        write: async (path, content, overwrite) => {
          const data = typeof content === 'string' ? new TextEncoder().encode(content) : content
          let written = path
          let offset = 0
          do {
            abort.signal.throwIfAborted()
            const piece = data.subarray(offset, offset + CHUNK)
            const done = offset + piece.length >= data.length
            const r = await file({ op: 'write', path, offset, done, overwrite }, piece)
            written = String(r.ok.path)
            offset += piece.length
          } while (offset < data.length)
          return written
        },
      }
      try {
        const content = await this.o.run(name, args, ctx)
        send({ t: 'result', id, content })
      } catch (e) {
        send({ t: 'result', id, content: [{ type: 'text', text: messageOf(e) }], isError: true })
      } finally {
        calls.delete(id)
        useLinkStatus.setState((s) => ({ running: s.running.filter((r) => r.key !== key) }))
      }
    }

    ws.onopen = () => send({ t: 'hello', v: LINK_VERSION, nonce: mine })
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      let m: Record<string, unknown>
      let data = new Uint8Array(0)
      try {
        if (typeof e.data === 'string') m = JSON.parse(e.data)
        else {
          const u = unpack(e.data)
          m = u.json as Record<string, unknown>
          data = u.data
        }
      } catch {
        ws.close()
        return
      }
      if (m.t === 'refused') return this.refuse(port, ws, String(m.message))
      if (!proved) {
        // nothing is told to a program that has not shown that it knows the code
        const theirs = String(m.nonce ?? '')
        if (m.t !== 'challenge' || m.proof !== proof(this.o.code, 'bridge', port, mine, theirs))
          return this.refuse(port, ws, 'The connection code does not match the bridge')
        proved = true
        send({
          t: 'auth',
          proof: proof(this.o.code, 'window', port, mine, theirs),
          id: this.o.id,
          state: this.o.state(),
        })
        return
      }
      if (m.t === 'ready') {
        conn.ready = true
        useLinkStatus.setState({ problem: null })
        this.count()
      } else if (m.t === 'call') void call(Number(m.id), String(m.name), m.args)
      else if (m.t === 'cancel') calls.get(Number(m.id))?.abort()
      else if (m.t === 'file') {
        const f = files.get(Number(m.id))
        files.delete(Number(m.id))
        if (m.error !== undefined) f?.fail(new Error(String(m.error)))
        else f?.ok({ ok: m.ok as Record<string, unknown>, data })
      }
    }
    ws.onclose = () => {
      if (this.conns.get(port) === conn) this.conns.delete(port)
      // Claude Code has quit: what it asked for stops
      for (const c of calls.values()) c.abort()
      for (const f of files.values()) f.fail(new Error('Claude Code has disconnected'))
      files.clear()
      this.count()
    }
  }
}
