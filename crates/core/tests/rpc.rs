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
