import { RpcEngine } from './rpc-engine'
import type { RpcOut, Transport } from './types'

/** Transport stub for unit tests: answers `hello`, rejects everything else unless a handler is given. */
export class FakeTransport implements Transport {
  readonly kind = 'fake' as const
  constructor(
    private readonly handlers: Record<string, (json: unknown, bin?: Uint8Array) => unknown> = {},
  ) {}
  async engineVersion() {
    return '0.0.0-fake'
  }
  async rpc(method: string, json: string, bin?: Uint8Array): Promise<RpcOut> {
    if (method === 'hello') {
      return {
        json: JSON.stringify({ message: 'Hello from the fake engine' }),
        bin: new Uint8Array(0),
      }
    }
    const h = this.handlers[method]
    if (!h) throw new Error(`fake engine: no handler for ${method}`)
    return { json: JSON.stringify(h(JSON.parse(json), bin)), bin: new Uint8Array(0) }
  }
  dispose() {}
}

export class FakeEngine extends RpcEngine {
  constructor(handlers?: ConstructorParameters<typeof FakeTransport>[0]) {
    super(new FakeTransport(handlers))
  }
}
