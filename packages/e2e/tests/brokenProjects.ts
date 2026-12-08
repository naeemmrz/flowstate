import { readFileSync } from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'

const root = path.resolve(import.meta.dirname, '../../..')

/** A saved project (demo_pbmc.fcs, one gate) and copies of it damaged in different ways. */
export function brokenProjects(): Record<string, Uint8Array> {
  const text = readFileSync(`${root}/fixtures/projects/demo_pbmc.project.json`, 'utf8')
  const proj = JSON.parse(text)
  const fcs = new Uint8Array(readFileSync(`${root}/demo/demo_pbmc.fcs`))
  const files = {
    'project.json': strToU8(JSON.stringify(proj)),
    [`fcs/${proj.sampleOrder[0]}`]: fcs,
  }
  const withJson = (json: string) => zipSync({ ...files, 'project.json': strToU8(json) })
  const good = zipSync(files)
  return {
    'good.flowstate': good,
    'empty.flowstate': new Uint8Array(0),
    'truncated_half.flowstate': good.subarray(0, Math.floor(good.length / 2)),
    'truncated_end.flowstate': good.subarray(0, good.length - 30),
    'future_schema.flowstate': withJson(
      JSON.stringify({ ...proj, schemaVersion: proj.schemaVersion + 1 }),
    ),
    'schema_missing.flowstate': withJson(JSON.stringify({ ...proj, schemaVersion: undefined })),
    'bad_json.flowstate': withJson(JSON.stringify(proj).slice(0, -50)),
    'no_project_json.flowstate': zipSync({ 'fcs/x': new Uint8Array([1, 2, 3]) }),
    'json_null.flowstate': zipSync({ 'project.json': strToU8('null') }),
    'samples_garbage.flowstate': withJson(
      JSON.stringify({
        ...proj,
        samples: { x: { id: 'x', name: 5, nEvents: 'abc', params: null } },
      }),
    ),
    'gates_garbage.flowstate': withJson(
      JSON.stringify({
        ...proj,
        gates: { g: { id: 'g', kind: 'rect', parentId: 'nope', name: null } },
      }),
    ),
    'not_zip.flowstate': strToU8('PK this is not really a zip'),
  }
}
