# Engine RPC contract (v1)

One entry point: `core::rpc::dispatch(&mut Session, method, json: &str, bin: &[u8]) -> Result<RpcOut, RpcError>`
where `RpcOut { json: String, bin: Vec<u8> }`. All requests and responses are camelCase-free snake_case JSON.
Bulk numeric data returns in `bin` as little-endian f32 unless stated. wasm exposes `rpc(method, json, bin)`;
Tauri exposes the same as one command. The TypeScript `Engine` wraps it in typed methods.

## Shared types

```
TransformSpec =
  {type:"linear"}                                           scale = raw
| {type:"log", decades:number=4.5, top:number}              scale = (log10(max(x,top*10^-decades)) - log10(top) + decades)/decades  in [0,1]
| {type:"logicle", t:number, w:number, m:number, a:number}  Parks logicle, scale in [0,1] (bit-compatible with flowCore/flowutils)
| {type:"biex", max_range:number, positive:number, negative:number, width:number}   FlowJo biexponential (mapped as CytoML flowjo_biexp), scale in [0,1]
| {type:"asinh", cofactor:number}                           scale = asinh(x/cofactor)
Dim   = {param:string, transform:TransformSpec}              param is $PnN
Gate  = {id:string, name:string, parent:string|null, dims:Dim[], shape:Shape}
Shape =
  {kind:"rect",    x:[number|null,number|null], y:[number|null,number|null]}   null = open end; y absent/ignored for 1-D
| {kind:"range",   x:[number|null,number|null]}                                 1-D (dims.length==1)
| {kind:"polygon", points:[[x,y],...]}                                          >=3 vertices, boundary counts as inside (rect/range/quadrant are min-inclusive, max-exclusive; ellipse includes its outline)
| {kind:"ellipse", cx,cy,a,b:number, angle:number}                              a,b semi-axes (scale space), angle radians CCW
| {kind:"boolean", op:"and"|"or"|"not", operands:string[]}                      operands are gate ids (any gate), dims ignored
Quadrant gates are four `rect` gates with open ends. Membership of gate g = membership(parent) AND own test (boolean: parent AND expr).
All gate geometry is in scale space of its dims' transforms (compensated values when the sample has compensation).
CompSpec = {detectors:string[], values:number[]}   n*n row-major spillover; row i = fluorochrome i, column j = detector j; compensated = observed * inverse(S)
```

## Methods

| method | request json (+bin) | response json (+bin) |
|---|---|---|
| `load_fcs` | `{name}` + bin=file bytes | `SampleInfo` |
| `unload_sample` | `{sample}` | `{}` |
| `set_compensation` | `{sample, comp:CompSpec\|null}` | `{}` |
| `evaluate` | `{sample, gates:Gate[]}` | `{total:number, counts:{[gateId]:number}}` |
| `hist2d` | `{sample, x:Dim, y:Dim, x_range:[lo,hi], y_range:[lo,hi], bins:[nx,ny], gates:Gate[], population:string\|null}` | `{nx,ny,max,count}` + bin = nx*ny f32 counts, index = iy*nx+ix, iy=0 is y_range[0] |
| `hist1d` | `{sample, x:Dim, range:[lo,hi], bins:number, gates, population}` | `{bins,max,count}` + bin = bins f32 counts |
| `points` | `{sample, x:Dim, y:Dim, gates, population, max_points:number, seed:number}` | `{n,total}` + bin = n*2 f32 (x,y scale space), deterministic subsample in file order |
| `stats` | `{sample, gates, populations:(string\|null)[], params:Dim[], stats:StatName[], space:"raw"\|"scale"}` | `{results:{[popId\|"__all__"]:{count:number, params:{[param]:{[stat]:number\|null}}}}}` |
| `axis_info` | `{param_range:number, transform:TransformSpec}` | `{default_range:[lo,hi], ticks:{value:number,label:string,major:boolean}[]}` ticks in scale space for default_range |
| `axis_ticks` | `{transform, range:[lo,hi]}` | `{ticks:[...]}` |
| `convert` | `{transform, values:number[], inverse:boolean}` | `{values:number[]}` raw->scale (or inverse) |
| `auto_comp` | `{controls:[{sample, detector:string}], unstained:string\|null}` | `CompSpec` (single-stain median/robust-slope method; later) |
| `export_events` | `{sample, gates, population:string\|null, format:"fcs"\|"csv", compensated:boolean, file_name?, time_as_ticks?:boolean}` | `{}` + bin = file bytes. CSV values are written `%.9g` (lossless for f32); the Time column is in seconds (`$TIMESTEP`, default 0.01) under the header `Time (s)` unless `time_as_ticks` |
| `parse_wsp` | bin = wsp xml | `WspImport` (later milestone) |

StatName = `count|mean|median|geomean|sd|cv|rcv|min|max|mode|p5|p10|p25|p75|p90|p95|p99`.  `__all__` = all events. `percent` stats are derived in TS from counts. Extra names: `geomean_n` = events > 0 (what `geomean` is taken over), `n_finite` = finite events. `cv` = 100 x sample SD / |mean|; `rcv` = 100 x 0.5 x (P84 - P16) / |median|. `space:"scale"` computes on the transformed values of each Dim.

SampleInfo = `{id:string, name:string, n_events:number, params:ParamInfo[], keywords:{[k]:string}, spillover:CompSpec|null, version:string}`
ParamInfo = `{index:number, name:string, stain:string|null, range:number, kind:"scatter"|"fluor"|"time"|"mass"|"other", min:number, max:number, p01:number, p99:number, log_decoded:boolean}`
`min/max/p01/p99` are raw (decoded, uncompensated) values. `id` is assigned by the engine (monotonic string).
Errors: non-2xx style `RpcError{code:string,message:string}` -> JS Error with message.

## Analysis, QC, derived parameters (v1.1)

Derived columns live on the sample next to the FCS parameters: they are gate-able, plottable, exported. `list_params {sample}` returns `{params: ParamInfo[]}` including derived ones; `drop_columns {sample, names}` removes them.

`run_analysis {kind, name, inputs:[{sample, gates, population}], params:Dim[], max_events_per_sample:number|null, seed, options}`
- kind `pca|tsne|umap|kmeans|flowsom|phenograph`. Features = the params in scale space (use asinh for CyTOF, logicle for fluorescence). Events failing a finite check are skipped.
- Feature scaling, `options.scale`: `"auto"` (default) scales every parameter to ~[0, 1] (0.5th..99.5th percentile over the population) when linear and transformed parameters are mixed, so linear scatter (0..262144) cannot dominate distances; `"unit"` always scales, `"none"` never. The response says `scaled`.
- Writes columns per sample: DR -> `<name>_1`, `<name>_2` (pca: one per component); kmeans/phenograph -> `<name>` (1-based cluster id); flowsom -> `<name>_node` and `<name>` (metacluster). Clustering labels EVERY finite population member, not only the downsampled fit (kmeans: nearest centre; flowsom: nearest node; phenograph: nearest cluster centroid), and PCA projects every member. t-SNE/UMAP write NaN outside the fitted subsample (gates on them should sit under an "embedded subsample" parent so percentages are relative to the embedded events).
- options: pca `{components}`, tsne `{perplexity, iterations, schedule:"opt_sne"}`, umap `{n_neighbors, min_dist, epochs}`, kmeans `{k}`, flowsom `{xdim,ydim,rlen,metaclusters,consensus}`, phenograph `{k,resolution}`. Out-of-range values are rejected with a message (never clamped): k in [2, n/10]; perplexity in [2, (n-1)/3]; iterations >= 250; neighbours in [2, n-1]; min_dist in [0, 1]; grid >= 2x2 with no more nodes than events; metaclusters in [2, nodes]; resolution > 0; components in [1, d].
- Response: `{columns:[{sample,name}], n_used, n_total, propagated, scaled, new_params:{[sample]:ParamInfo[]}, explained_variance?, total_variance?, modularity?, flowsom?:{xdim,ydim,layout:[[x,y]],node_counts,node_meta,edges:[[a,b,w]]}, clusters?:{n,counts,medians(n*d),mem(n*d),d}}`. `explained_variance` is each component's share of the TOTAL input variance (sums to < 1 unless all components are kept). `clusters.counts` cover all labelled events; medians/MEM come from the fitted events.

Off-engine runs (browser): the same run split in three so the fit can run in a separate worker while the main engine keeps serving gating, with progress and cancel (terminate the worker).
- `analysis_prepare` (same request) -> `{token, d, scaled, chunks:[{sample, n_all, n_pick}]}`, bin per chunk = `f32[n_all*d]` features then `u32[n_pick]` fitted indices.
- `analysis_fit {kind, name, seed, options, d, chunks:[{n_all, n_pick}]}` + that bin: stateless (any engine instance; wasm export `analysis_fit(json, bin, progress)`), returns the summary fields plus `names`, bin = per column, per chunk `f32[n_all]`.
- `analysis_commit {token, names}` + the fit bin writes the columns -> `{columns, new_params}`; `analysis_discard {token}` drops a prepared run.
- `get_columns {sample, names}` -> `{n_events}`, bin `f32[n_events]` per name; `set_columns {sample, names}` + bin restores them (result cache) -> `{new_params}`.

`run_qc {sample, params?:QcParams, name?="QC"}` writes derived `QC` (1 keep / 0 flagged) and returns `{name, report:{n_events,n_removed,by_reason,flow_rate:{bin_centers,rates},signal_bin_centers,channel_medians,flagged_bins,warnings}, param:ParamInfo}`. Gate `QC >= 0.5` to keep good events.

## CyTOF, workspace import (v1.2)
- `bead_normalize {sample, config?}`: corrects channels in place (originals backed up; `restore_columns {sample}` reverts), adds derived `Bead` and `BeadKeep` 0/1 columns, returns `{report, corrected}`.
- `debarcode {sample, key:{n,m}|{rows}, channels, cofactor?, sep_cutoff?, mahal_cutoff?}` adds `Barcode` (1-based, NaN unassigned), `BC_separation`, `BC_mahalanobis`; returns `{counts, yields, sep_cutoff, mahal_cutoff, n_barcodes}`.
- `gaussian_filter {sample, filter?, n_mad?}` adds `GaussOK` (0/1) from Event_length/Center/Offset/Width/Residual bounds.
- `parse_wsp` / `parse_gatingml` (bin = XML) return the `WspImport` model of docs/engineering/wsp-format.md.
