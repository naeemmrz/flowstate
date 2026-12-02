# Known issues

- **Layout editor, Safari/WebKit:** dragging a plot item with the pointer does not move it under Playwright's WebKit
  (all other layout and app tests pass on WebKit). Chromium is fine. The gesture is implemented in
  `packages/ui/src/views/layout/PageCanvas.tsx` with window-level pointer listeners. WebKit cannot run on the development
  machine (missing host libraries), so this needs debugging on a machine with WebKit installed. The test is marked
  `fixme` for the webkit project only.
- Workspace import counts match FlowJo's exactly on three public workspaces (biexponential, arcsinh, ellipse). CurlyQuad and tethered
  gates, FlowJo v9/v11 workspaces, layouts and tables are not imported yet (see `wsp-format.md`).
- Bead normalisation and debarcoding are tested on synthetic data only.
- **Ellipse gates from FlowJo on logicle axes count 2-3 % fewer events than FlowJo reports.** On
  `8_color_ICS_with_ellipse.wsp` the ellipse gives 7,024 / 5,871 / 6,004 events against FlowJo's 7,256 /
  6,002 / 6,133; FlowKit 1.3.2, which converts FlowJo's foci the same way, gives 7,023 / 5,871 / 6,004.
  The difference lies in how FlowJo evaluates its own ellipse in display space, which is not documented;
  polygons and rectangles on the same parents agree to 0.15 %. The FlowJo check panel shows these rows
  as "differs". An ellipse on linear axes (`single_ellipse_51_events.wsp`) matches FlowJo exactly.
- **Ellipse counts vs flowkit:** FlowState tests an imported or drawn ellipse exactly (rotated ellipse from centre, semi-axes and angle;
  FlowJo foci and GatingML covariance are converted to those, boundary included), while flowkit polygonises the ellipse. On the
  8-colour ICS workspace one event of 356 sits within the polygon's chord error (FlowState 356, flowkit 355); FlowState's is the exact count.
- **Boundary rule:** rectangle, range and quadrant gates are min-inclusive, max-exclusive (Gating-ML 2.0, the FlowJo parity rule);
  polygons and ellipses include their outline (trap T15). The gating inspector says so under the geometry fields. One exception:
  a side drawn to the top of the axis (the end of the scale) also includes the events stored exactly at that maximum
  (saturated values), so a gate dragged to the corner keeps every on-scale event; imported gates keep FlowJo's rule.
