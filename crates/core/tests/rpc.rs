use flowstate_core::rpc::Session;
use serde_json::{Value, json};

fn fixture(name: &str) -> Vec<u8> {
    let p = format!(
        "{}/../../fixtures/fcs/small/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(p).expect("fixture present")
}

fn call(s: &mut Session, m: &str, req: Value, bin: &[u8]) -> (Value, Vec<u8>) {
    let out = s
        .call(m, &req.to_string(), bin)
        .unwrap_or_else(|e| panic!("{m}: {e}"));
    (serde_json::from_str(&out.json).unwrap(), out.bin)
}

fn f32s(b: &[u8]) -> Vec<f32> {
    b.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

#[test]
fn load_gate_histogram_stats_export_roundtrip() {
    let mut s = Session::new();
    let (info, _) = call(
        &mut s,
        "load_fcs",
        json!({"name":"t"}),
        &fixture("fortessa_fcs30.fcs"),
    );
    let id = info["id"].as_str().unwrap().to_string();
    let n = info["n_events"].as_u64().unwrap();
    assert!(n > 1000);
    let params = info["params"].as_array().unwrap();
    let fsc = params.iter().find(|p| p["name"] == "FSC-A").expect("FSC-A")["name"]
        .as_str()
        .unwrap();
    let ssc = params.iter().find(|p| p["name"] == "SSC-A").expect("SSC-A")["name"]
        .as_str()
        .unwrap();
    let lin = json!({"type":"linear"});
    let dims = json!([{"param":fsc,"transform":lin},{"param":ssc,"transform":lin}]);

    // everything-gate partitions into inside + outside via a boolean NOT
    let gates = json!([
        {"id":"all","name":"all","parent":null,"dims":dims,"shape":{"kind":"rect","x":[null,null],"y":[null,null]}},
        {"id":"half","name":"half","parent":"all","dims":dims,"shape":{"kind":"rect","x":[0.0,100000.0],"y":[null,null]}},
        {"id":"rest","name":"rest","parent":"all","dims":[],"shape":{"kind":"boolean","op":"not","operands":["half"]}}
    ]);
    let (ev, _) = call(&mut s, "evaluate", json!({"sample":id,"gates":gates}), &[]);
    let c = |k: &str| ev["counts"][k].as_u64().unwrap();
    assert!(c("all") <= n);
    assert_eq!(c("half") + c("rest"), c("all"));

    let (h, bin) = call(
        &mut s,
        "hist2d",
        json!({"sample":id,"x":{"param":fsc,"transform":lin},"y":{"param":ssc,"transform":lin},
               "x_range":[0.0,262144.0],"y_range":[0.0,262144.0],"bins":[64,64],"gates":gates,"population":"half"}),
        &[],
    );
    assert_eq!(f32s(&bin).len(), 64 * 64);
    let sum: f32 = f32s(&bin).iter().sum();
    assert!(sum as u64 <= c("half"));
    assert_eq!(h["count"].as_u64().unwrap(), c("half"));

    let (st, _) = call(
        &mut s,
        "stats",
        json!({"sample":id,"gates":gates,"populations":[null,"half"],"params":[{"param":fsc,"transform":lin}],
               "stats":["count","median","mean"],"space":"raw"}),
        &[],
    );
    assert_eq!(st["results"]["__all__"]["count"].as_u64().unwrap(), n);
    assert!(
        st["results"]["half"]["params"][fsc]["median"]
            .as_f64()
            .unwrap()
            < 100000.0
    );

    let (_, fcs) = call(
        &mut s,
        "export_events",
        json!({"sample":id,"gates":gates,"population":"half","format":"fcs","compensated":false}),
        &[],
    );
    let (back, _) = call(&mut s, "load_fcs", json!({"name":"x"}), &fcs);
    assert_eq!(back["n_events"].as_u64().unwrap(), c("half"));

    let (ax, _) = call(
        &mut s,
        "axis_info",
        json!({"param_range":262144.0,"transform":{"type":"logicle","t":262144.0,"w":0.5,"m":4.5,"a":0.0}}),
        &[],
    );
    assert!(ax["ticks"].as_array().unwrap().len() > 4);
}

#[test]
fn compensation_changes_columns_and_errors_are_clear() {
    let mut s = Session::new();
    let (info, _) = call(
        &mut s,
        "load_fcs",
        json!({"name":"c"}),
        &fixture("test_comp_example.fcs"),
    );
    let id = info["id"].as_str().unwrap();
    let sp = info["spillover"].clone();
    assert!(sp.is_object(), "fixture carries a spillover matrix");
    call(
        &mut s,
        "set_compensation",
        json!({"sample":id,"comp":sp}),
        &[],
    );
    call(
        &mut s,
        "set_compensation",
        json!({"sample":id,"comp":null}),
        &[],
    );
    let err = s
        .call("hist2d", "{\"sample\":\"nope\"}", &[])
        .err()
        .unwrap();
    assert!(!err.message.is_empty());
    assert!(s.call("bogus", "{}", &[]).is_err());
}

#[test]
fn analyses_write_derived_columns() {
    let mut s = Session::new();
    let (info, _) = call(
        &mut s,
        "load_fcs",
        json!({"name":"a"}),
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
    assert!(fl.len() >= 3);
    for (kind, opts) in [
        ("pca", json!({})),
        ("kmeans", json!({"k":4})),
        ("flowsom", json!({"xdim":4,"ydim":4,"metaclusters":4})),
        ("tsne", json!({"iterations":250})),
        ("umap", json!({"epochs":50})),
    ] {
        let (r, _) = call(
            &mut s,
            "run_analysis",
            json!({"kind":kind,"name":kind,"inputs":[{"sample":id,"gates":[],"population":null}],
                   "params":fl,"max_events_per_sample":3000,"seed":7,"options":opts}),
            &[],
        );
        assert!(r["n_used"].as_u64().unwrap() >= 10, "{kind}");
        assert!(!r["columns"].as_array().unwrap().is_empty(), "{kind}");
    }
    let (lp, _) = call(&mut s, "list_params", json!({"sample":id}), &[]);
    let names: Vec<&str> = lp["params"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"umap_1") && names.contains(&"flowsom") && names.contains(&"kmeans"));
    // derived columns can be gated and exported
    let dims = json!([{"param":"umap_1","transform":{"type":"linear"}}]);
    let gates = json!([{"id":"g","name":"g","parent":null,"dims":dims,"shape":{"kind":"range","x":[null,0.0]}}]);
    let (ev, _) = call(&mut s, "evaluate", json!({"sample":id,"gates":gates}), &[]);
    assert!(ev["counts"]["g"].as_u64().unwrap() as usize <= n);
    let (_, bytes) = call(
        &mut s,
        "export_events",
        json!({"sample":id,"gates":[],"population":null,"format":"fcs","compensated":false}),
        &[],
    );
    let (back, _) = call(&mut s, "load_fcs", json!({"name":"b"}), &bytes);
    assert!(
        back["params"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["name"] == "umap_1")
    );
    call(
        &mut s,
        "drop_columns",
        json!({"sample":id,"names":["umap_1","umap_2"]}),
        &[],
    );
}

#[test]
fn qc_writes_keep_column() {
    let mut s = Session::new();
    let (info, _) = call(
        &mut s,
        "load_fcs",
        json!({"name":"q"}),
        &fixture("fortessa_fcs30.fcs"),
    );
    let id = info["id"].as_str().unwrap();
    let (r, _) = call(&mut s, "run_qc", json!({"sample":id}), &[]);
    assert_eq!(r["name"], "QC");
    assert!(r["report"]["n_events"].as_u64().unwrap() > 0);
    let g = json!([{"id":"k","name":"k","parent":null,"dims":[{"param":"QC","transform":{"type":"linear"}}],"shape":{"kind":"range","x":[0.5,null]}}]);
    let (ev, _) = call(&mut s, "evaluate", json!({"sample":id,"gates":g}), &[]);
    assert!(ev["counts"]["k"].as_u64().unwrap() > 0);
}

#[test]
fn wsp_import_and_cytof_calls_respond() {
    let mut s = Session::new();
    let xml =
        br#"<?xml version="1.0"?><Workspace version="20.0" name="t"><SampleList/></Workspace>"#;
    let (r, _) = call(&mut s, "parse_wsp", json!({}), xml);
    assert!(r["samples"].is_array());
    assert!(s.call("parse_wsp", "{}", b"not xml").is_err());
    let (info, _) = call(
        &mut s,
        "load_fcs",
        json!({"name":"g"}),
        &fixture("fortessa_fcs30.fcs"),
    );
    let id = info["id"].as_str().unwrap();
    // CyTOF calls on a non-CyTOF file must fail with a clear error, never panic
    let e = s.call("bead_normalize", &json!({"sample":id}).to_string(), &[]);
    assert!(e.is_err());
    // the Gaussian filter refuses instead of "keeping 100%" without the Helios pulse parameters
    let e = s
        .call("gaussian_filter", &json!({"sample":id}).to_string(), &[])
        .err()
        .expect("refused");
    assert!(e.to_string().contains("Event_length"), "{e}");
}

#[test]
fn gates_on_missing_parameters_count_zero_instead_of_failing() {
    let mut s = Session::new();
    let (info, _) = call(
        &mut s,
        "load_fcs",
        json!({"name":"m"}),
        &fixture("fortessa_fcs30.fcs"),
    );
    let id = info["id"].as_str().unwrap();
    let lin = json!({"type":"linear"});
    let fsc = info["params"][0]["name"].as_str().unwrap();
    let gates = json!([
        {"id":"a","name":"a","parent":null,"dims":[{"param":fsc,"transform":lin}],"shape":{"kind":"range","x":[null,null]}},
        {"id":"b","name":"b","parent":null,"dims":[{"param":"UMAP_1","transform":lin}],"shape":{"kind":"range","x":[0.0,1.0]}}
    ]);
    let (ev, _) = call(&mut s, "evaluate", json!({"sample":id,"gates":gates}), &[]);
    assert!(ev["counts"]["a"].as_u64().unwrap() > 0);
    assert_eq!(ev["counts"]["b"].as_u64().unwrap(), 0);
}

#[test]
fn compensated_export_drops_spillover_and_is_not_compensated_again() {
    let mut s = Session::new();
    let (info, _) = call(
        &mut s,
        "load_fcs",
        json!({"name":"c"}),
        &fixture("test_comp_example.fcs"),
    );
    let id = info["id"].as_str().unwrap().to_string();
    let original = info["keywords"]["$FIL"].as_str().unwrap_or("c").to_string();
    assert!(
        info["keywords"]["FCSVERSION"]
            .as_str()
            .unwrap()
            .starts_with("FCS")
    );
    call(
        &mut s,
        "set_compensation",
        json!({"sample":id,"comp":info["spillover"]}),
        &[],
    );
    let export = |s: &mut Session, sample: &str, format: &str, comp: bool| {
        call(
            s,
            "export_events",
            json!({"sample":sample,"gates":[],"population":null,"format":format,
                   "compensated":comp,"file_name":"c - all events.fcs"}),
            &[],
        )
        .1
    };
    let comp_csv = export(&mut s, &id, "csv", true);
    let fcs = export(&mut s, &id, "fcs", true);
    let (back, _) = call(&mut s, "load_fcs", json!({"name":"b"}), &fcs);
    assert!(back["spillover"].is_null());
    let kw = &back["keywords"];
    assert_eq!(kw["FLOWSTATE_COMPENSATED"], "1");
    assert_eq!(kw["$FIL"], "c - all events.fcs");
    assert_eq!(kw["$ORIGINALFILE"].as_str().unwrap(), original);
    for k in ["$SPILLOVER", "$SPILL", "SPILL", "SPILLOVER", "$COMP"] {
        assert!(kw.get(k).is_none(), "{k} kept");
    }
    // re-exporting the re-imported file without compensation gives the compensated values
    let bid = back["id"].as_str().unwrap().to_string();
    assert_eq!(export(&mut s, &bid, "csv", false), comp_csv);
    // and it stays flagged, since its data are already compensated
    let again = export(&mut s, &bid, "fcs", false);
    let (b2, _) = call(&mut s, "load_fcs", json!({"name":"b2"}), &again);
    assert_eq!(b2["keywords"]["FLOWSTATE_COMPENSATED"], "1");

    // an uncompensated export keeps the acquisition matrix
    let raw = export(&mut s, &id, "fcs", false);
    let (r, _) = call(&mut s, "load_fcs", json!({"name":"r"}), &raw);
    assert!(r["spillover"].is_object());
    assert!(r["keywords"].get("FLOWSTATE_COMPENSATED").is_none());
}

#[test]
fn streamed_load_matches_whole_file_load() {
    let bytes = fixture("fortessa_fcs30.fcs");
    let mut s = Session::new();
    let (whole, _) = call(&mut s, "load_fcs", json!({"name":"a"}), &bytes);
    let (b, _) = call(
        &mut s,
        "load_fcs_begin",
        json!({"size": bytes.len()}),
        &bytes[..bytes.len().min(65536)],
    );
    let token = b["token"].as_str().unwrap().to_string();
    let (lo, hi) = (
        b["data_begin"].as_u64().unwrap() as usize,
        b["data_end"].as_u64().unwrap() as usize,
    );
    assert_eq!(b["n_events"], whole["n_events"]);
    for c in bytes[lo..hi].chunks(100_003) {
        call(&mut s, "load_fcs_chunk", json!({"token":token}), c);
    }
    let (streamed, _) = call(
        &mut s,
        "load_fcs_end",
        json!({"token":token,"name":"a"}),
        &[],
    );
    let strip = |mut v: Value| {
        v.as_object_mut().unwrap().remove("id");
        v
    };
    assert_eq!(strip(streamed.clone()), strip(whole.clone()));
    // the token is gone; an incomplete stream is an error, not a short sample
    assert!(
        s.call("load_fcs_chunk", &json!({"token":token}).to_string(), &[])
            .is_err()
    );
    let (b, _) = call(
        &mut s,
        "load_fcs_begin",
        json!({"size": bytes.len()}),
        &bytes,
    );
    let t2 = b["token"].as_str().unwrap().to_string();
    call(
        &mut s,
        "load_fcs_chunk",
        json!({"token":t2}),
        &bytes[lo..lo + 1000],
    );
    assert!(
        s.call(
            "load_fcs_end",
            &json!({"token":t2,"name":"x"}).to_string(),
            &[]
        )
        .is_err()
    );
}

#[test]
fn compensated_columns_computed_on_demand_equal_the_full_matrix_product() {
    let bytes = fixture("test_comp_example.fcs");
    let ds = flowstate_fcs::read(&bytes).unwrap();
    let sp = ds.spillover.clone().unwrap();
    let spec = flowstate_compensation::CompSpec::new(sp.detectors.clone(), sp.values.clone());
    let want = flowstate_compensation::apply(&ds.frame, &spec).unwrap();
    let mut s = Session::new();
    let (info, _) = call(&mut s, "load_fcs", json!({"name":"c"}), &bytes);
    let id = info["id"].as_str().unwrap().to_string();
    call(
        &mut s,
        "set_compensation",
        json!({"sample":id,"comp":info["spillover"]}),
        &[],
    );
    let fcs = call(
        &mut s,
        "export_events",
        json!({"sample":id,"gates":[],"population":null,"format":"fcs","compensated":true}),
        &[],
    )
    .1;
    let back = flowstate_fcs::read(&fcs).unwrap();
    for (idx, col) in &want {
        let name = &ds.frame.columns()[*idx].meta.name;
        let got = &back.frame.column_by_name(name).unwrap().data;
        assert!(
            got.iter().zip(col).all(|(a, b)| a.to_bits() == b.to_bits()),
            "{name}"
        );
    }
    // a matrix naming a detector the sample lacks is refused up front
    let bad = json!({"detectors":["nope"],"values":[1.0]});
    let Err(e) = s.call(
        "set_compensation",
        &json!({"sample":id,"comp":bad}).to_string(),
        &[],
    ) else {
        panic!("a matrix with an unknown detector was accepted")
    };
    assert!(e.to_string().contains("nope"), "{e}");
}
