import type { FcsSummary } from '@flowstate/schemas'
import type { Engine } from './types'

/** In-memory engine for unit tests and Storybook-style UI work. */
export class FakeEngine implements Engine {
  readonly kind = 'fake' as const
  async engineVersion() {
    return '0.0.0-fake'
  }
  async hello(name: string) {
    return `Hello, ${name}! (fake engine)`
  }
  async summarizeFcs(bytes: Uint8Array): Promise<FcsSummary> {
    return {
      version: 'FCS3.1',
      n_params: 0,
      n_events: bytes.byteLength,
      datatype: 'F',
      byteord: '1,2,3,4',
      cytometer: 'fake',
      parameters: [],
      n_keywords: 0,
    }
  }
  dispose() {}
}
