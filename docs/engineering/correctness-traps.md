# Correctness traps (each one is a named test)

Every trap below has a fixture and a test whose name starts with the trap id. A PR that touches
the relevant area must keep these green. Reference implementations: flowCore / flowWorkspace /
CytoML (R), FlowKit / fcsparser / flowutils (Python). FlowJo's own exported counts are the final
arbiter when references disagree.

| Id | Trap | Rule |
|---|---|---|
| T01 | **Biexponential vs logicle.** FlowJo `width` is negative (e.g. -10, -100); `W = log10(-width)/2` only in the common case; `length` (256) is FlowJo's channel unit; `maxRange` is in raw units; `neg` → A; `pos` → M. | Implement the mapping as CytoML `flowjo_biexp`; validate axis ticks and gate counts on `.wsp` fixtures. Never pick W by eye. |
| T02 | **`$PnE` decode.** I-type value v with `$PnE = f1,f2` (f1>0) decodes as `10^(f1·v/$PnR)·f2`; `f2=0` means 1. | Never apply to F/D data (spec requires `0,0`; vendors violate — warn and ignore). Apply `$PnG` only when `$PnE=0,0`. |
| T03 | **Integer bit masking.** `$PnB=16` with `$PnR=1024` → mask to 10 bits; non-power-of-2 `$PnR` → `ceil(log2)`; FCS 2.0 may pack non-byte widths. | Honour mixed `$BYTEORD` (`2,1,4,3`), never assume LE/BE. |
| T04 | **FlowJo channel vs scale coordinates.** v10 gate vertices are in channel space (0..`length`) for transformed params and raw units for linear params; v9 uses 0..4096. | Convert once at import; verify every imported gate's count equals `<Population count>`. cytolib is the reference. |
| T05 | **f32 vs f64.** Store f32; compute transforms/compensation/stats in f64; never compare f32 equality after a round trip. | `log` of ≤0 is defined as clip-to-min-scale (GatingML `flog` undefined → -inf, clipped). |
| T06 | **Tethered gates.** Offset is relative to the anchor statistic on the *parent* population per sample. | Recompute on parent change; export to `.wsp` as frozen per-sample gates. |
| T07 | **GatingML transforms embedded in gates.** `transformation-ref` on a dimension overrides display transforms; `compensation-ref` selects `FCS`/`uncompensated`/matrix id. | Parameter matching is exact `$PnN`. |
| T08 | **Time scaling.** `$TIMESTEP` gives seconds per unit (3.x); 2.0 may use `$BTIM/$ETIM`; CyTOF Time is ms; Accuri/BD may split Time Lo/Hi. | Time gates store seconds; convert per sample. |
| T09 | **CyTOF Gaussian params and Event_length** are linear and excluded from "all markers"; metals default to arcsinh cofactor 5; `$PnR` often garbage. | Ranges from data for mass channels. |
| T10 | **FlowJo quadrant orientation.** Q1=UL, Q2=UR, Q3=LR, Q4=LL (clockwise from upper-left); names embed `X+ , Y+`; CurlyQuad arms stored as angles from centre. | Store both representations; test all four counts. |
| T11 | **Spillover orientation.** `$SPILLOVER` is source-fluor × detector; compensation applies `x · inv(S)`. Older Diva `$COMP` may store the inverse. | Detect by diagonal/magnitude heuristics; ask the user when ambiguous. |
| T12 | **Ellipse representations.** FlowJo stores two foci + distance; GatingML stores mean/cov/dist². | Convert exactly, in scale space. |
| T13 | **`$PnN` collisions.** Duplicate names across samples, Cytek raw/unmixed same-name columns. | Identity is `(name, index)` per sample; user-approved alignment on concatenation. |
| T14 | **Below-log-minimum events** are clamped for display but must still be evaluated for gating in transform space, never dropped. | |
| T15 | **Boundary inclusion.** FlowJo treats points on a gate boundary as inside. | Polygon/rect/ellipse tests include boundary cases. |
| T16 | **TEXT delimiter escaping.** A doubled delimiter inside a value is a literal delimiter; an empty value is invalid in 3.0 but common in the wild. | Parse leniently, round-trip verbatim. |
| T17 | **HEADER offsets of 0** (files > 99,999,999 bytes) mean use `$BEGINDATA/$ENDDATA` from TEXT. | |
