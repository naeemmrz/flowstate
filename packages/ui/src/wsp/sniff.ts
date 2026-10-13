/**
 * Decide between a FlowJo workspace and an ISAC Gating-ML document from the root element only.
 * (FlowJo files mention the Gating-ML namespace in their header, so a text search would be wrong.)
 */
export function sniffFormat(text: string): 'wsp' | 'gatingml' {
  const stripped = text
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '')
  const root = /<\s*([\w:.-]+)/.exec(stripped)?.[1] ?? ''
  const local = root.includes(':') ? root.slice(root.indexOf(':') + 1) : root
  return /^Gating-ML$/i.test(local) ? 'gatingml' : 'wsp'
}
