# FlowJo `.wsp` and GatingML import (`crates/wsp`)

`flowstate_wsp::import_wsp(xml) -> Result<WspImport, WspError>` and
`flowstate_wsp::import_gatingml(xml)` turn a FlowJo v10 workspace or an ISAC Gating-ML 2.0 document
into the engine model of `engine-api.md`. Nothing panics on bad input: failures are `WspError`
(`Xml`, `WrongRoot`, `Invalid`) and everything skippable becomes a string in `warnings`.

## Output

```
WspImport { format: "flowjo-wsp"|"gating-ml", workspace_name, flowjo_version, samples, groups, warnings }
ImportedSample { name, sample_id, uri, keywords, groups, compensation: {name,detectors,values}|null,
                 transforms: {param: TransformSpec}, gates: ImportedGate[], expected_total, counts: {gateId: n} }
ImportedGate { gate: Gate<TransformSpec>, path, owning_group, expected_count }
```

`gate` serialises to exactly the engine `Gate` JSON, so `ImportedSample.gates[*].gate` can be passed
straight to `evaluate`. Gates are in tree order (parents and boolean operands first). `compensation`
is a row-major `n*n` spillover (row = fluorochrome, column = detector). `expected_count` is FlowJo's
`<Population count>` (the value `-1`, "not computed", is omitted) so the app can show a verification
badge after evaluating. Gating-ML yields one pseudo-sample named `(Gating-ML)` that serves as a
template. serde_json's `float_roundtrip` feature is enabled for this crate so numbers survive a JSON
round trip bit-exactly.

## Pipeline

1. **Parse** (`roxmltree`, DTDs refused, element depth capped at 256 by a linear pre-scan because the
   parser recurses): typed `RawSample`/`RawPop`/`RawGate`/`RawTransform`/`RawComp`. Attributes are
   matched by local name so FlowJo's namespace prefixes do not matter.
2. **Resolve quirks** (below).
3. **Emit** engine gates, transforms and compensation.

Per sample, FlowJo's `SampleNode` holds the complete population tree (group gates are copied into
it, tailored gates have an empty `owningGroup`), so the importer emits the per-sample tree and
reports `owning_group` rather than reconstructing group templates (FlowKit takes the same route).

## Conventions resolved at import

| Topic | FlowJo/Gating-ML stores | Engine gets |
|---|---|---|
| Rectangle/polygon coordinates (T04) | **raw** units, transform kept per sample | `transform.apply(raw)` per axis; open ends stay `null` |
| Ellipse (T12) | 2 foci + 4 edge points in a 256x256 display space, linear over each axis' transformed range | centre/semi-axes/angle in scale space. Centre and focal direction from the foci, along-axis semi-length from the edge points, other axis from the focal distance (the method FlowKit validated against FlowJo). Display fraction `f` maps to scale by an exact per-axis affine (linear: `min + f*(max-min)`, arcsinh: `f*(M+A)ln10 - A ln10`, logicle/biex/log: `f`), then the 2x2 matrix is decomposed so non-uniform axis scaling gives a correctly rotated ellipse |
| Quadrants (T10) | four `RectangleGate`s named `Q1..Q4` | four rect gates with open ends, unchanged |
| `eventsInside="0"` | complement | `X.in` (the shape) plus `X = not(X.in)`; children attach to `X` |
| Boolean nodes | `AndNode/OrNode/NotNode` with `Dependent name="Path/To/Pop"` | `boolean` gate; paths resolved against the sample tree; `NotNode` with several dependents gets an `X.or` helper because the engine's `not` takes one operand; unresolved path skips the gate |
| `Comp-` prefix (T07) | dimension `Comp-CD4 PE-Cy7 FLR-A`, matrix `prefix`/`suffix` | param `CD4 PE-Cy7 FLR-A`; the engine compensates detector columns in place. A gate that names the *uncompensated* detector is imported with a warning (it will see compensated values) |
| Transforms | `linear`, `log(offset,decades)`, `logicle(T,W,M,A)`, `biex(maxRange,neg,width,pos,length)`, `asinh/fasinh(T,M,A)` | `linear`, `log{decades, top=offset*10^decades}`, `logicle`, `biex` with `length` passed through (256 in `.wsp`, T01), `asinh{cofactor = T/sinh(M ln10)}`. Unknown kinds fall back to linear with a warning |
| Time gates (T08) | seconds | divided by `$TIMESTEP` (when the sample keyword exists) to raw ticks |
| Gating-ML `fasinh`/`flin` | normalised to `[0,1]`-like scales | rescaled by a per-axis affine onto the engine's unnormalised `asinh` / `linear`; `logicle` and `flog` are identical and pass through |
| Gating-ML ellipsoid | mean, covariance, distance^2 | semi-axes `sqrt(d^2 * eig)`, angle of the principal axis; per-axis affine applied to the covariance |
| Gating-ML quadrants | dividers (one or more values each) + `Quadrant` position lists | one rect/range gate per quadrant, intervals between consecutive divider values; quadrants over three dividers are skipped individually |
| Gating-ML complements | `use-as-complement` on a `gateReference` | `not` helper gate (`<id>.not<k>`) |
| Spectrum matrix refs | dimension named by *fluorochrome* | mapped to the same-index detector; matrix becomes the sample compensation |
| FlowState's own export (`packages/ui/src/export/gatingml.ts`) | ids are XML names; `<fs:name ref>` (namespace `urn:flowstate:gating-ml`) in a gate's custom_info, and `<fs:timestep param value>` in top-level custom_info for time in seconds | the gate is named after `fs:name`; a flin time dimension is divided by its time step back to ticks. Files without these are read as before |

## Coverage matrix

| Feature | FlowJo `.wsp` | Gating-ML 2.0 |
|---|---|---|
| Rectangle, 1-D range | yes | yes |
| Polygon | yes | yes |
| Ellipse | yes (foci form) | yes (2-D; 3-D skipped) |
| Quadrant | yes (as rects) | yes (1-2 positions) |
| Boolean AND/OR/NOT | yes | yes (+complement refs) |
| Gate hierarchy | yes | yes (`parent_id`) |
| Logicle, log, linear, biex, arcsinh | yes | logicle, flog, flin, fasinh |
| Hyperlog, ratio, derived (`new-dimension`) | n/a | gate skipped with a warning |
| Spillover matrix per sample | yes (square; spectral skipped) | `spectrumMatrix` (square) |
| Keywords, groups, sample URIs, FlowJo counts | yes | n/a |
| Group templates + tailored overrides | per-sample trees with `owning_group` | n/a |
| CurlyQuad, tethered, polygon-with-eventsInside variants, derived parameters | not seen in public fixtures; unknown gate kinds are skipped with their subtree and reported | n/a |
| Layouts, table editor, stats columns | not imported yet (reported) | n/a |
| FlowJo v9 / v11 differences | untested | n/a |

## Verification

* `cargo test -p flowstate-wsp`: hand-written XML for every gate type and quirk, ten public FlowJo
  workspaces and a dozen ISAC/FlowKit Gating-ML files (provenance in `fixtures/README.md`), a check
  that the number of emitted gates equals the number of `<Population>/<AndNode>/...` elements, a JSON
  round trip, and a pass of **every imported gate through `flowstate_gating::evaluate`** on random
  columns so dimension counts, shapes and the DAG are proven valid. Malformed, truncated, mutated,
  random and deeply nested input never panics.
* `count_verification_hook` (ignored): with `FLOWSTATE_WSP_FCS_DIR` pointing at the FCS files named
  by the workspaces, the engine integration test should evaluate each sample and compare
  `ImportedSample.counts` (target: exact, tolerance 0.01 %). The public workspaces reference FCS
  files that are not redistributable here, so this check is the open item for M3.

## Known gaps and judgement calls

* FlowJo `biex` is exact only to the precision of the engine's transform port (T01); counts on
  biex-heavy workspaces must be checked against FlowJo before trusting them.
* `NotNode` is imported as `parent AND NOT(dependents)`; FlowJo's precise parent scoping for NOT
  populations is unverified without FlowJo counts.
* Ellipse axis assignment follows FlowKit's rule (first edge pair = axis along the foci, the second
  edge point is ignored); an ellipse whose first and third edge points fall on the same side is
  skipped with a warning.
* Time conversion assumes FlowJo gates on `Time` are in seconds.
