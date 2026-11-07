use flowstate_core::rpc::Session;
use serde_json::{Value, json};

fn fixture(name: &str) -> Vec<u8> {
    let p = format!(
        "{}/../../fixtures/fcs/small/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(p).expect("fixture present")
}

fn call(s: &mut Session, m: &str, req: &Value, bin: &[u8]) -> (Value, Vec<u8>) {
    let out = s
        .call(m, &req.to_string(), bin)
        .unwrap_or_else(|e| panic!("{m}: {e}"));
    (serde_json::from_str(&out.json).unwrap(), out.bin)
}

fn f32s(b: &[u8]) -> Vec<f32> {
    b.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect()
}

/// Loaded sample id, event count and four asinh-transformed fluorescence dims.
fn setup(s: &mut Session) -> (String, usize, Vec<Value>, Value) {
    let (info, _) = call(
        s,
        "load_fcs",
        &json!({"name":"a"}),
        &fixture("fortessa_fcs30.fcs"),
    );
    let id = info["id"].as_str().unwrap().to_string();
    let n = info["n_events"].as_u64().unwrap() as usize;
    let fl: Vec<Value> = info["params"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["kind"] == "fluor")
        .take(4)
        .map(|p| json!({"param": p["name"], "transform": {"type":"asinh","cofactor":150.0}}))
        .collect();
    (id, n, fl, info)
}

fn req(kind: &str, id: &str, fl: &[Value], max: usize, opts: Value) -> Value {
    json!({"kind":kind,"name":kind,"inputs":[{"sample":id,"gates":[],"population":null}],
           "params":fl,"max_events_per_sample":max,"seed":7,"options":opts})
}

fn column(s: &mut Session, id: &str, name: &str) -> Vec<f32> {
    let (_, bin) = call(s, "get_columns", &json!({"sample":id,"names":[name]}), &[]);
    f32s(&bin)
}

#[test]
fn split_run_matches_one_shot_and_labels_every_event() {
    let mut a = Session::new();
    let (id, n, fl, _) = setup(&mut a);
    let r = req("kmeans", &id, &fl, 1000, json!({"k":4}));
    let (one, _) = call(&mut a, "run_analysis", &r, &[]);
    let one_col = column(&mut a, &id, "kmeans");

    let mut b = Session::new();
    let (id2, _, _, _) = setup(&mut b);
    let r2 = req("kmeans", &id2, &fl, 1000, json!({"k":4}));
    let (prep, feats) = call(&mut b, "analysis_prepare", &r2, &[]);
    let mut fit_req = r2.clone();
    fit_req["d"] = prep["d"].clone();
    fit_req["chunks"] = prep["chunks"].clone();
    // the fit runs on a separate engine instance that has no samples at all
    let mut worker = Session::new();
    let (fit, outs) = call(&mut worker, "analysis_fit", &fit_req, &feats);
    let (com, _) = call(
        &mut b,
        "analysis_commit",
        &json!({"token": prep["token"], "names": fit["names"]}),
        &outs,
    );
    assert_eq!(com["columns"].as_array().unwrap().len(), 1);
    assert_eq!(column(&mut b, &id2, "kmeans"), one_col);
    assert_eq!(fit["clusters"], one["clusters"]);
    assert_eq!(one["n_used"].as_u64().unwrap(), 1000);
    let total = one["n_total"].as_u64().unwrap() as usize;
    assert!(total > 1000 && total <= n);
    assert_eq!(one["propagated"], true);
    // every finite member is labelled, not just the 1,000 fitted events
    assert_eq!(one_col.iter().filter(|v| v.is_finite()).count(), total);
    let counts: u64 = one["clusters"]["counts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c.as_u64().unwrap())
        .sum();
    assert_eq!(counts as usize, total);
    // a token is single-use
    assert!(
        b.call(
            "analysis_commit",
            &json!({"token": prep["token"], "names": fit["names"]}).to_string(),
            &outs
        )
        .is_err()
    );
}

#[test]
fn subsampled_phenograph_and_flowsom_label_all_events() {
    let mut s = Session::new();
    let (id, _, fl, _) = setup(&mut s);
    for (kind, opts) in [
        ("phenograph", json!({"k":15})),
        ("flowsom", json!({"xdim":4,"ydim":4,"metaclusters":5})),
    ] {
        let (r, _) = call(&mut s, "run_analysis", &req(kind, &id, &fl, 800, opts), &[]);
        let total = r["n_total"].as_u64().unwrap() as usize;
        assert!(total > 800);
        let col = column(&mut s, &id, kind);
        assert_eq!(
            col.iter().filter(|v| v.is_finite()).count(),
            total,
            "{kind}"
        );
        let k = r["clusters"]["n"].as_u64().unwrap() as f32;
        assert!(
            col.iter()
                .filter(|v| v.is_finite())
                .all(|&v| v >= 1.0 && v <= k)
        );
    }
}

#[test]
fn embeddings_stay_on_the_fitted_subsample_and_pca_spans_all() {
    let mut s = Session::new();
    let (id, _, fl, _) = setup(&mut s);
    let (u, _) = call(
        &mut s,
        "run_analysis",
        &req("umap", &id, &fl, 600, json!({"epochs":30})),
        &[],
    );
    assert_eq!(u["propagated"], false);
    let col = column(&mut s, &id, "umap_1");
    assert_eq!(col.iter().filter(|v| v.is_finite()).count(), 600);

    let (p, _) = call(
        &mut s,
        "run_analysis",
        &req("pca", &id, &fl, 600, json!({"components":2})),
        &[],
    );
    let ev: Vec<f64> = p["explained_variance"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    // share of the total variance of all four inputs: two components explain less than all of it
    assert!(
        ev[0] >= ev[1] && ev[0] + ev[1] < 0.999 && ev[1] > 0.0,
        "{ev:?}"
    );
    let col = column(&mut s, &id, "pca_1");
    assert_eq!(
        col.iter().filter(|v| v.is_finite()).count(),
        p["n_total"].as_u64().unwrap() as usize
    );
    let (all, _) = call(
        &mut s,
        "run_analysis",
        &req("pca", &id, &fl, 600, json!({"components":4})),
        &[],
    );
    let sum: f64 = all["explained_variance"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .sum();
    assert!((sum - 1.0).abs() < 1e-6);
}

#[test]
fn invalid_parameters_are_rejected_not_clamped() {
    let mut s = Session::new();
    let (id, _, fl, _) = setup(&mut s);
    for (kind, opts, needle) in [
        ("kmeans", json!({"k":0}), "Clusters (k)"),
        ("kmeans", json!({"k":100000}), "Clusters (k)"),
        ("tsne", json!({"perplexity":-5}), "Perplexity"),
        (
            "tsne",
            json!({"perplexity":30, "iterations":100}),
            "Iterations",
        ),
        ("umap", json!({"n_neighbors":0}), "Neighbours"),
        ("umap", json!({"min_dist":1.5}), "Min distance"),
        (
            "flowsom",
            json!({"xdim":3,"ydim":3,"metaclusters":20}),
            "Metaclusters",
        ),
        ("flowsom", json!({"metaclusters":0}), "Metaclusters"),
        ("phenograph", json!({"resolution":-1}), "Resolution"),
        ("pca", json!({"components":9}), "Components"),
    ] {
        let e = s
            .call(
                "run_analysis",
                &req(kind, &id, &fl, 2000, opts).to_string(),
                &[],
            )
            .err()
            .unwrap_or_else(|| panic!("{kind} accepted bad options"));
        assert!(e.message.contains(needle), "{kind}: {}", e.message);
    }
}

#[test]
fn fit_can_be_cancelled_through_progress() {
    let mut s = Session::new();
    let (id, _, fl, _) = setup(&mut s);
    let r = req("umap", &id, &fl, 2000, json!({}));
    let (prep, feats) = call(&mut s, "analysis_prepare", &r, &[]);
    let mut fit_req = r.clone();
    fit_req["d"] = prep["d"].clone();
    fit_req["chunks"] = prep["chunks"].clone();
    let mut seen = Vec::new();
    let mut calls = 0;
    let e = flowstate_core::runjob::fit_rpc(&fit_req.to_string(), &feats, &mut |p| {
        seen.push(p);
        calls += 1;
        calls < 5
    })
    .err()
    .expect("cancelled");
    assert_eq!(e.code, "cancelled");
    assert!(seen.iter().all(|p| (0.0..=1.0).contains(p)));
    call(
        &mut s,
        "analysis_discard",
        &json!({"token": prep["token"]}),
        &[],
    );
}

#[test]
fn mixed_linear_and_transformed_parameters_are_scaled() {
    let mut s = Session::new();
    let (id, _, mut fl, info) = setup(&mut s);
    let fsc = info["params"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "FSC-A")
        .unwrap()["name"]
        .clone();
    fl.push(json!({"param": fsc, "transform": {"type":"linear"}}));
    let (prep, feats) = call(
        &mut s,
        "analysis_prepare",
        &req("kmeans", &id, &fl, 500, json!({"k":3})),
        &[],
    );
    assert_eq!(prep["scaled"], true);
    let v = f32s(&feats);
    let d = fl.len();
    let n_all = prep["chunks"][0]["n_all"].as_u64().unwrap() as usize;
    // every dimension ends up on a comparable ~[0, 1] scale, FSC-A included
    for k in 0..d {
        let col: Vec<f32> = (0..n_all).map(|i| v[i * d + k]).collect();
        let inside = col.iter().filter(|x| (-0.05..=1.05).contains(*x)).count();
        assert!(inside as f64 > 0.97 * n_all as f64, "dim {k}");
    }
    let (p2, _) = call(
        &mut s,
        "analysis_prepare",
        &req("kmeans", &id, &fl, 500, json!({"k":3, "scale":"none"})),
        &[],
    );
    assert_eq!(p2["scaled"], false);
}

#[test]
fn cached_columns_round_trip() {
    let mut s = Session::new();
    let (id, n, fl, _) = setup(&mut s);
    call(
        &mut s,
        "run_analysis",
        &req("kmeans", &id, &fl, 1000, json!({"k":3})),
        &[],
    );
    let (_, bin) = call(
        &mut s,
        "get_columns",
        &json!({"sample":id,"names":["kmeans"]}),
        &[],
    );
    assert_eq!(bin.len(), n * 4);
    let mut t = Session::new();
    let (id2, _, _, _) = setup(&mut t);
    let (r, _) = call(
        &mut t,
        "set_columns",
        &json!({"sample":id2,"names":["km_cached"]}),
        &bin,
    );
    assert_eq!(r["new_params"][0]["name"], "km_cached");
    assert_eq!(column(&mut t, &id2, "km_cached"), f32s(&bin));
    assert!(
        t.call(
            "set_columns",
            &json!({"sample":id2,"names":["x"]}).to_string(),
            &bin[..8]
        )
        .is_err()
    );
}

#[test]
fn mem_uses_asinh_of_raw_values_not_the_display_transform() {
    let mut s = Session::new();
    let (id, _, fl, _) = setup(&mut s);
    let names: Vec<&str> = fl.iter().map(|d| d["param"].as_str().unwrap()).collect();
    // same markers shown on a logicle scale: MEM must still be computed on asinh(x / 150)
    let shown: Vec<Value> = names
        .iter()
        .map(|p| json!({"param": p, "transform": {"type":"logicle","t":262144.0,"w":0.5,"m":4.5,"a":0.0}}))
        .collect();
    let (r, _) = call(
        &mut s,
        "run_analysis",
        &req("kmeans", &id, &shown, 1_000_000, json!({"k":4})),
        &[],
    );
    let labels: Vec<u32> = column(&mut s, &id, "kmeans")
        .iter()
        .map(|&v| v as u32)
        .collect();
    let raw: Vec<Vec<f32>> = names.iter().map(|p| column(&mut s, &id, p)).collect();
    // fitted events = every event with finite features, in file order
    let keep: Vec<usize> = (0..labels.len())
        .filter(|&i| labels[i] >= 1 && raw.iter().all(|c| c[i].is_finite()))
        .collect();
    let d = names.len();
    let mut t = Vec::with_capacity(keep.len() * d);
    for &i in &keep {
        for c in &raw {
            t.push((c[i] / 150.0).asinh());
        }
    }
    let lab: Vec<u32> = keep.iter().map(|&i| labels[i] - 1).collect();
    let want = flowstate_algos_cluster::mem_scores(&t, keep.len(), d, &lab).unwrap();
    let got: Vec<f32> = r["clusters"]["mem"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap() as f32)
        .collect();
    assert_eq!(got.len(), want.scores.len());
    for (g, w) in got.iter().zip(&want.scores) {
        assert!((g - w).abs() < 1e-3, "{got:?} vs {:?}", want.scores);
    }
}

#[test]
fn merge_option_folds_clusters_and_keeps_ids() {
    for (kind, opts) in [
        ("kmeans", json!({"k":4})),
        ("flowsom", json!({"xdim":4,"ydim":4,"metaclusters":5})),
    ] {
        let mut a = Session::new();
        let (id, _, fl, _) = setup(&mut a);
        let (base, _) = call(
            &mut a,
            "run_analysis",
            &req(kind, &id, &fl, 1000, opts.clone()),
            &[],
        );
        let before = column(&mut a, &id, kind);
        let mut b = Session::new();
        let (id2, _, _, _) = setup(&mut b);
        let mut o = opts.clone();
        o["merge"] = json!([[4, 2]]);
        let (m, _) = call(&mut b, "run_analysis", &req(kind, &id2, &fl, 1000, o), &[]);
        let after = column(&mut b, &id2, kind);
        for (x, y) in before.iter().zip(&after) {
            let want = if *x == 4.0 { 2.0 } else { *x };
            assert_eq!(*y, want, "{kind}");
        }
        let n = base["clusters"]["n"].as_u64().unwrap();
        assert_eq!(m["clusters"]["n"].as_u64().unwrap(), n, "{kind}: ids kept");
        let c = |v: &Value, i: usize| v["clusters"]["counts"][i].as_u64().unwrap();
        assert_eq!(c(&m, 3), 0);
        assert_eq!(c(&m, 1), c(&base, 1) + c(&base, 3));
        let d = m["clusters"]["d"].as_u64().unwrap() as usize;
        assert_eq!(
            m["clusters"]["mem"].as_array().unwrap().len(),
            n as usize * d
        );
        assert!(
            m["clusters"]["mem"].as_array().unwrap()[3 * d..4 * d]
                .iter()
                .all(|v| v == 0.0)
        );
        if kind == "flowsom" {
            let meta = m["flowsom"]["node_meta"].as_array().unwrap();
            assert!(meta.iter().all(|v| v != 3));
        }
    }
    let mut s = Session::new();
    let (id, _, fl, _) = setup(&mut s);
    for (merge, msg) in [
        (json!([[1, 9]]), "no cluster 9"),
        (json!([[1, 2], [2, 3]]), "more than one group"),
        (json!([[1]]), "at least two"),
        (json!("x"), "groups of cluster numbers"),
    ] {
        let r = req("kmeans", &id, &fl, 1000, json!({"k":4, "merge": merge}));
        let e = s
            .call("run_analysis", &r.to_string(), &[])
            .err()
            .expect("rejected");
        assert!(e.to_string().contains(msg), "{e}");
    }
}

#[test]
fn prepared_features_are_the_finite_events_column_by_column() {
    let mut s = Session::new();
    let (id, _, fl, _) = setup(&mut s);
    let names: Vec<String> = fl
        .iter()
        .map(|d| d["param"].as_str().unwrap().to_string())
        .collect();
    let raw: Vec<Vec<f32>> = names.iter().map(|n| column(&mut s, &id, n)).collect();
    let r = req("kmeans", &id, &fl, 50, json!({"k":3,"scale":"none"}));
    let (prep, bin) = call(&mut s, "analysis_prepare", &r, &[]);
    let d = fl.len();
    let c = &prep["chunks"][0];
    let (n_all, n_pick) = (
        c["n_all"].as_u64().unwrap() as usize,
        c["n_pick"].as_u64().unwrap() as usize,
    );
    assert_eq!(n_pick, 50);
    let feats = f32s(&bin[..n_all * d * 4]);
    let finite: Vec<usize> = (0..raw[0].len())
        .filter(|&i| raw.iter().all(|c| (c[i] / 150.0).asinh().is_finite()))
        .collect();
    assert_eq!(finite.len(), n_all);
    for (row, &i) in finite.iter().enumerate().step_by(37) {
        for k in 0..d {
            let want = (raw[k][i] / 150.0).asinh();
            assert!(
                (feats[row * d + k] - want).abs() < 1e-3,
                "row {row} dim {k}"
            );
        }
    }
    // the picked events' MEM values (asinh of the raw values) follow the indices
    let at = n_all * d * 4;
    let pick: Vec<u32> = bin[at..at + n_pick * 4]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| u32::from_le_bytes(*b))
        .collect();
    let mem = f32s(&bin[at + n_pick * 4..]);
    assert_eq!(mem.len(), n_pick * d);
    for (j, &p) in pick.iter().enumerate().step_by(7) {
        let i = finite[p as usize];
        for k in 0..d {
            // the fixture's fluorescence channels use the 150 cofactor
            let want = (raw[k][i] / 150.0).asinh();
            assert!((mem[j * d + k] - want).abs() < 1e-3);
        }
    }
}

#[test]
fn per_input_params_stand_in_for_the_request_params() {
    let mut a = Session::new();
    let (id, _, fl, _) = setup(&mut a);
    let r = req("kmeans", &id, &fl, 1000, json!({"k":4}));
    call(&mut a, "run_analysis", &r, &[]);
    let plain = column(&mut a, &id, "kmeans");

    // the request names the group's parameters; this sample measures them on its own channels
    let mut b = Session::new();
    let (id2, _, _, _) = setup(&mut b);
    let group: Vec<Value> = (0..fl.len())
        .map(|i| json!({"param": format!("G{i}"), "transform": fl[i]["transform"]}))
        .collect();
    let mut r2 = req("kmeans", &id2, &group, 1000, json!({"k":4}));
    r2["inputs"][0]["params"] = json!(fl);
    call(&mut b, "run_analysis", &r2, &[]);
    assert_eq!(column(&mut b, &id2, "kmeans"), plain);

    // without them the group's names are unknown to the sample; a wrong length is refused
    let r3 = req("kmeans", &id2, &group, 1000, json!({"k":4}));
    assert!(b.call("run_analysis", &r3.to_string(), &[]).is_err());
    let mut r4 = r2.clone();
    r4["inputs"][0]["params"] = json!(&fl[..2]);
    assert!(b.call("run_analysis", &r4.to_string(), &[]).is_err());
}
