# Known issues

- **Layout editor, Safari/WebKit:** dragging a plot item with the pointer does not move it under Playwright's WebKit
  (all other layout and app tests pass on WebKit). Chromium is fine. The gesture is implemented in
  `packages/ui/src/views/layout/PageCanvas.tsx` with window-level pointer listeners. WebKit cannot run on the development
  machine (missing host libraries), so this needs debugging on a machine with WebKit installed. The test is marked
  `fixme` for the webkit project only.
- Workspace import counts match FlowJo's exactly on three public workspaces (biexponential, arcsinh, ellipse). CurlyQuad and tethered
  gates, FlowJo v9/v11 workspaces, layouts and tables are not imported yet (see `wsp-format.md`).
- Bead normalisation and debarcoding are tested on synthetic data only.
- **Ellipse counts vs flowkit:** FlowState tests an imported or drawn ellipse exactly (rotated ellipse from centre, semi-axes and angle;
  FlowJo foci and GatingML covariance are converted to those, boundary included), while flowkit polygonises the ellipse. On the
  8-colour ICS workspace one event of 356 sits within the polygon's chord error (FlowState 356, flowkit 355); FlowState's is the exact count.
- **Boundary rule:** rectangle, range and quadrant gates are min-inclusive, max-exclusive (Gating-ML 2.0, the FlowJo parity rule);
  polygons and ellipses include their outline (trap T15). The gating inspector says so under the geometry fields.
