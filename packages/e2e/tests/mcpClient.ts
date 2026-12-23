import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const root = path.resolve(import.meta.dirname, '../../..')
const EXE = process.platform === 'win32' ? '.exe' : ''
/** The bridge: `cargo build --release -p flowstate-mcp`, or FS_MCP_BIN. */
export const BRIDGE =
  process.env.FS_MCP_BIN ?? path.join(root, `target/release/flowstate-mcp${EXE}`)

export interface ToolResult {
  text: string
  images: Buffer[]
  isError: boolean
}

/** A small MCP client on the bridge's stdin and stdout, as Claude Code is one. */
export class McpClient {
  readonly home = fs.mkdtempSync(path.join(os.tmpdir(), 'flowstate-mcp-'))
  readonly progress: { progress: number; message: string }[] = []
  private child: ChildProcess
  private next = 0
  private waiting = new Map<number, (m: Record<string, any>) => void>()

  constructor() {
    if (!fs.existsSync(BRIDGE))
      throw new Error(`${BRIDGE} is missing: cargo build --release -p flowstate-mcp`)
    this.child = spawn(BRIDGE, [], {
      env: { ...process.env, FLOWSTATE_MCP_HOME: this.home, CLAUDE_PROJECT_DIR: this.home },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const lines = readline.createInterface({ input: this.child.stdout as NodeJS.ReadableStream })
    lines.on('line', (line) => {
      const m = JSON.parse(line)
      if (m.method === 'notifications/progress') this.progress.push(m.params)
      else this.waiting.get(m.id)?.(m)
    })
  }

  async code(): Promise<string> {
    const file = path.join(this.home, 'claude-connection-code')
    for (let i = 0; i < 100 && !fs.existsSync(file); i++)
      await new Promise((r) => setTimeout(r, 50))
    return fs.readFileSync(file, 'utf8').trim()
  }

  send(m: object): void {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  }

  request(method: string, params: object = {}): Promise<Record<string, any>> {
    const id = ++this.next
    return new Promise((ok) => {
      this.waiting.set(id, ok)
      this.send({ id, method, params })
    })
  }

  /** Id the next request will have (to cancel it). */
  get nextId(): number {
    return this.next + 1
  }

  async tool(name: string, args: object = {}): Promise<ToolResult> {
    const m = await this.request('tools/call', {
      name,
      arguments: args,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        progressToken: this.next + 1,
      },
    })
    if (m.error) throw new Error(m.error.message)
    const content = m.result.content as { type: string; text?: string; data?: string }[]
    return {
      text: content.flatMap((c) => c.text ?? []).join('\n'),
      images: content.flatMap((c) => (c.data ? [Buffer.from(c.data, 'base64')] : [])),
      isError: m.result.isError === true,
    }
  }

  /** The text of a call that must succeed. */
  async ok(name: string, args: object = {}): Promise<string> {
    const r = await this.tool(name, args)
    if (r.isError) throw new Error(`${name}: ${r.text}`)
    return r.text
  }

  async json(name: string, args: object = {}): Promise<any> {
    return JSON.parse(await this.ok(name, args))
  }

  close(): void {
    this.child.stdin?.end()
    fs.rmSync(this.home, { recursive: true, force: true })
  }
}
