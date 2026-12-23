use flowstate_fcs::{FcsError, ParamKind, format_g9, read, write_csv, write_csv_with, write_fcs};
use flowstate_frame::{ColumnMeta, EventFrame};
use proptest::prelude::*;
use std::path::PathBuf;

/// Assemble a file with header offsets only (FCS 2.0 style) or with $BEGINDATA/$ENDDATA in TEXT too.
fn build(version: &str, kws: &[(&str, &str)], data: &[u8], offsets_in_text: bool) -> Vec<u8> {
    let make_text = |b: usize, e: usize| {
        let mut t = vec![b'/'];
        let mut push = |k: &str, v: &str| {
            t.extend_from_slice(format!("{k}/{v}/").as_bytes());
        };
        for (k, v) in kws {
            push(k, v);
        }
        if offsets_in_text {
            push("$BEGINDATA", &b.to_string());
            push("$ENDDATA", &e.to_string());
        }
        t
    };
    let (mut b, mut e) = (0, 0);
    let mut text = make_text(b, e);
    for _ in 0..5 {
        b = 58 + text.len();
        e = b + data.len() - 1;
        text = make_text(b, e);
    }
    let header = format!(
        "{version:<10}{:>8}{:>8}{:>8}{:>8}{:>8}{:>8}",
        58,
        58 + text.len() - 1,
        b,
        e,
        0,
        0
    );
    let mut out = header.into_bytes();
    out.extend_from_slice(&text);
    out.extend_from_slice(data);
    out
}

fn col(ds: &flowstate_fcs::Dataset, i: usize) -> &[f32] {
    &ds.frame.column(i).unwrap().data
}

#[test]
fn int16_little_endian_masks_to_range() {
    // $P1R=1024 -> mask 1023; raw 0x0405 (1029) becomes 5; 1023 stays.
    let data: Vec<u8> = [0x0405u16, 1023, 7, 0xFFFF]
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .collect();
    let f = build(
        "FCS3.0",
        &[
            ("$PAR", "1"),
            ("$TOT", "4"),
            ("$DATATYPE", "I"),
            ("$BYTEORD", "1,2"),
            ("$MODE", "L"),
            ("$P1N", "FSC-A"),
            ("$P1B", "16"),
            ("$P1R", "1024"),
            ("$P1E", "0,0"),
        ],
        &data,
        false,
    );
    let ds = read(&f).unwrap();
    assert_eq!(col(&ds, 0), &[5.0, 1023.0, 7.0, 1023.0]);
    assert_eq!(ds.params[0].kind, ParamKind::Scatter);
}

#[test]
fn int16_big_endian() {
    let data: Vec<u8> = [1u16, 258, 65535]
        .iter()
        .flat_map(|v| v.to_be_bytes())
        .collect();
    let f = build(
        "FCS2.0",
        &[
            ("$PAR", "1"),
            ("$TOT", "3"),
            ("$DATATYPE", "I"),
            ("$BYTEORD", "4,3,2,1"),
            ("$P1N", "X"),
            ("$P1B", "16"),
            ("$P1R", "65536"),
        ],
        &data,
        false,
    );
    assert_eq!(col(&read(&f).unwrap(), 0), &[1.0, 258.0, 65535.0]);
}

#[test]
fn int32_mixed_byte_order() {
    // $BYTEORD 3,4,1,2: file bytes [b0,b1,b2,b3] have significance 3,4,1,2 (1 = least significant).
    let value: u32 = 0x1122_3344;
    let bytes = [
        ((value >> 16) & 0xFF) as u8,
        ((value >> 24) & 0xFF) as u8,
        (value & 0xFF) as u8,
        ((value >> 8) & 0xFF) as u8,
    ];
    let f = build(
        "FCS3.1",
        &[
            ("$PAR", "1"),
            ("$TOT", "1"),
            ("$DATATYPE", "I"),
            ("$BYTEORD", "3,4,1,2"),
            ("$P1N", "X"),
            ("$P1B", "32"),
            ("$P1R", "4294967296"),
        ],
        &bytes,
        true,
    );
    assert_eq!(col(&read(&f).unwrap(), 0), &[value as f32]);
}

#[test]
fn int8_and_variable_widths() {
    let data = [10u8, 0x34, 0x12, 200, 0x00, 0x01];
    let f = build(
        "FCS3.0",
        &[
            ("$PAR", "2"),
            ("$TOT", "2"),
            ("$DATATYPE", "I"),
            ("$BYTEORD", "1,2"),
            ("$P1N", "A"),
            ("$P1B", "8"),
            ("$P1R", "256"),
            ("$P2N", "B"),
            ("$P2B", "16"),
            ("$P2R", "65536"),
        ],
        &data,
        false,
    );
    let ds = read(&f).unwrap();
    assert_eq!(col(&ds, 0), &[10.0, 200.0]);
    assert_eq!(col(&ds, 1), &[0x1234 as f32, 256.0]);
}

#[test]
fn pne_log_decode_and_gain() {
    // P1: 4 decades over range 1024, f2=0 -> 1: v=512 -> 10^(4*512/1024)=100. P2: gain 2: 100 -> 50.
    // P3: log with f2=5: v=512 -> 5*10^2.
    let data: Vec<u8> = [512u16, 100, 512]
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .collect();
    let f = build(
        "FCS3.0",
        &[
            ("$PAR", "3"),
            ("$TOT", "1"),
            ("$DATATYPE", "I"),
            ("$BYTEORD", "1,2"),
            ("$P1N", "L"),
            ("$P1B", "16"),
            ("$P1R", "1024"),
            ("$P1E", "4,0"),
            ("$P2N", "G"),
            ("$P2B", "16"),
            ("$P2R", "1024"),
            ("$P2E", "0,0"),
            ("$P2G", "2"),
            ("$P3N", "M"),
            ("$P3B", "16"),
            ("$P3R", "1024"),
            ("$P3E", "4,5"),
        ],
        &data,
        false,
    );
    let ds = read(&f).unwrap();
    assert!((col(&ds, 0)[0] - 100.0).abs() < 1e-4);
    assert_eq!(col(&ds, 1), &[50.0]);
    assert!((col(&ds, 2)[0] - 500.0).abs() < 1e-3);
    assert!(ds.params[0].log_decoded && !ds.params[1].log_decoded);
}

#[test]
fn float_ignores_gain_and_log_with_warning() {
    let data: Vec<u8> = [3.5f32].iter().flat_map(|v| v.to_le_bytes()).collect();
    let f = build(
        "FCS3.0",
        &[
            ("$PAR", "1"),
            ("$TOT", "1"),
            ("$DATATYPE", "F"),
            ("$BYTEORD", "1,2,3,4"),
            ("$P1N", "X"),
            ("$P1B", "32"),
            ("$P1R", "262144"),
            ("$P1E", "4,1"),
            ("$P1G", "10"),
        ],
        &data,
        false,
    );
    let ds = read(&f).unwrap();
    assert_eq!(col(&ds, 0), &[3.5]);
    assert!(ds.warnings.iter().any(|w| w.contains("ignored")));
}

#[test]
fn double_big_endian() {
    let data: Vec<u8> = [1.25f64, -2.5]
        .iter()
        .flat_map(|v| v.to_be_bytes())
        .collect();
    let f = build(
        "FCS3.1",
        &[
            ("$PAR", "1"),
            ("$TOT", "2"),
            ("$DATATYPE", "D"),
            ("$BYTEORD", "8,7,6,5,4,3,2,1"),
            ("$P1N", "X"),
            ("$P1B", "64"),
            ("$P1R", "1"),
        ],
        &data,
        true,
    );
    assert_eq!(col(&read(&f).unwrap(), 0), &[1.25, -2.5]);
}

#[test]
fn fcs32_per_parameter_datatype() {
    // FCS 3.2: $PnDATATYPE overrides $DATATYPE for one parameter, so a row mixes widths and types.
    // Here: float signal, 32-bit integer Time, double signal; no $MODE (optional since 3.2).
    let mut data = Vec::new();
    for (a, t, d) in [(1.5f32, 7u32, -2.25f64), (300.0, 70_000, 1e5)] {
        data.extend_from_slice(&a.to_le_bytes());
        data.extend_from_slice(&t.to_le_bytes());
        data.extend_from_slice(&d.to_le_bytes());
    }
    let f = build(
        "FCS3.2",
        &[
            ("$PAR", "3"),
            ("$TOT", "2"),
            ("$DATATYPE", "F"),
            ("$BYTEORD", "1,2,3,4"),
            ("$P1N", "FSC-A"),
            ("$P1B", "32"),
            ("$P1R", "262144"),
            ("$P2N", "Time"),
            ("$P2B", "32"),
            ("$P2R", "4294967296"),
            ("$P2DATATYPE", "I"),
            ("$P3N", "BL1-A"),
            ("$P3B", "64"),
            ("$P3R", "262144"),
            ("$P3DATATYPE", "D"),
        ],
        &data,
        true,
    );
    let ds = read(&f).unwrap();
    assert_eq!(ds.frame.n_events(), 2);
    assert_eq!(col(&ds, 0), &[1.5, 300.0]);
    assert_eq!(col(&ds, 1), &[7.0, 70_000.0]);
    assert_eq!(col(&ds, 2), &[-2.25, 1e5]);
    assert!(ds.warnings.is_empty(), "{:?}", ds.warnings);

    // exported as float throughout: the per-parameter types must not travel with the keywords
    let again = read(&write_fcs(&ds.frame, &ds.params, &ds.keywords)).unwrap();
    assert!(again.keywords.get("$P2DATATYPE").is_none());
    for i in 0..3 {
        assert_eq!(col(&again, i), col(&ds, i));
    }

    // a type the reader does not know is refused, not read as the file's default
    let mut bad = f.clone();
    let at = bad
        .windows(15)
        .position(|w| w == b"$P2DATATYPE/I/$")
        .unwrap();
    bad[at + 12] = b'A';
    assert!(matches!(read(&bad), Err(FcsError::UnsupportedDatatype(_))));
}

fn one_float(extra: &[(&str, &str)], in_text: bool) -> Vec<u8> {
    let mut kws = vec![
        ("$PAR", "1"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$MODE", "L"),
        ("$P1N", "FSC-A"),
        ("$P1B", "32"),
        ("$P1R", "1024"),
    ];
    kws.extend_from_slice(extra);
    build("FCS3.1", &kws, &1.0f32.to_le_bytes(), in_text)
}

#[test]
fn a_spillover_with_an_absurd_size_is_malformed_not_empty() {
    // 65536 detectors: n × n is 0 in a 32-bit engine, so "no values" used to pass the shape
    // check there and the empty matrix was then inverted
    let names = vec!["X"; 65_536].join(",");
    let f = one_float(
        &[("$TOT", "1"), ("$SPILLOVER", &format!("65536,{names}"))],
        false,
    );
    let ds = read(&f).unwrap();
    assert!(ds.spillover.is_none());
    assert!(
        ds.warnings.iter().any(|w| w.contains("malformed")),
        "{:?}",
        ds.warnings
    );
}

#[test]
fn thousands_of_parameters_with_one_name_are_renamed_quickly() {
    let n = 4096;
    let owned: Vec<(String, String)> = (1..=n)
        .flat_map(|i| {
            [
                (format!("$P{i}N"), "X".to_string()),
                (format!("$P{i}B"), "32".to_string()),
                (format!("$P{i}R"), "1024".to_string()),
            ]
        })
        .collect();
    let mut kws = vec![
        ("$PAR", "4096"),
        ("$TOT", "1"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$MODE", "L"),
    ];
    kws.extend(owned.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    let f = build("FCS3.1", &kws, &vec![0u8; 4 * n], false);
    let started = std::time::Instant::now();
    let ds = read(&f).unwrap();
    assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    assert_eq!(ds.params[0].name, "X");
    assert_eq!(ds.params[1].name, "X_2");
    assert_eq!(ds.params[n - 1].name, format!("X_{n}"));
}

#[test]
fn a_data_end_beyond_the_file_without_tot_is_an_error() {
    // header data offsets 0, $BEGINDATA 0 and an $ENDDATA at the top of the 32-bit range, no
    // $TOT: the count used to overflow (a panic in a checked build, 0 events without a word else)
    let file = |end: Option<usize>| {
        let mk = |b: usize| {
            let (b, e) = (b.to_string(), end.unwrap_or(b + 3).to_string());
            one_float(&[("$BEGINDATA", &b), ("$ENDDATA", &e)], false)
        };
        let at =
            |f: &[u8]| -> usize { String::from_utf8_lossy(&f[26..34]).trim().parse().unwrap() };
        let begin = at(&mk(at(&mk(100))));
        let mut f = mk(begin);
        assert_eq!(at(&f), begin);
        f[26..42].fill(b' ');
        f
    };
    assert_eq!(read(&file(None)).unwrap().frame.n_events(), 1);
    assert!(read(&file(Some(usize::MAX))).is_err());
}

#[test]
fn a_supplemental_text_segment_is_reported() {
    let f = one_float(
        &[
            ("$TOT", "1"),
            ("$BEGINSTEXT", "5000"),
            ("$ENDSTEXT", "5999"),
        ],
        false,
    );
    let ds = read(&f).unwrap();
    assert!(
        ds.warnings.iter().any(|w| w.contains("supplemental TEXT")),
        "{:?}",
        ds.warnings
    );
    let plain = one_float(
        &[("$TOT", "1"), ("$BEGINSTEXT", "0"), ("$ENDSTEXT", "0")],
        false,
    );
    assert!(read(&plain).unwrap().warnings.is_empty());
}

#[test]
fn zero_header_offsets_use_text_keywords() {
    let data: Vec<u8> = [1.0f32, 2.0].iter().flat_map(|v| v.to_le_bytes()).collect();
    let mut f = build(
        "FCS3.1",
        &[
            ("$PAR", "1"),
            ("$TOT", "2"),
            ("$DATATYPE", "F"),
            ("$BYTEORD", "1,2,3,4"),
            ("$P1N", "X"),
            ("$P1B", "32"),
            ("$P1R", "1"),
        ],
        &data,
        true,
    );
    f[26..34].copy_from_slice(b"       0");
    f[34..42].copy_from_slice(b"       0");
    assert_eq!(col(&read(&f).unwrap(), 0), &[1.0, 2.0]);
}

#[test]
fn rejects_ascii_list_mode_and_truncation() {
    let kw_a = [
        ("$PAR", "1"),
        ("$TOT", "1"),
        ("$DATATYPE", "A"),
        ("$BYTEORD", "1,2,3,4"),
        ("$P1N", "X"),
        ("$P1B", "8"),
        ("$P1R", "1"),
    ];
    let f = build("FCS3.0", &kw_a, &[0u8; 4], false);
    assert!(matches!(read(&f), Err(FcsError::UnsupportedDatatype(_))));

    let kw_m = [
        ("$PAR", "1"),
        ("$TOT", "1"),
        ("$DATATYPE", "F"),
        ("$MODE", "C"),
        ("$BYTEORD", "1,2,3,4"),
        ("$P1N", "X"),
        ("$P1B", "32"),
        ("$P1R", "1"),
    ];
    let f = build("FCS3.0", &kw_m, &[0u8; 4], false);
    assert!(matches!(read(&f), Err(FcsError::UnsupportedMode(_))));

    let kw = [
        ("$PAR", "1"),
        ("$TOT", "10"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$P1N", "X"),
        ("$P1B", "32"),
        ("$P1R", "1"),
    ];
    let f = build("FCS3.0", &kw, &[0u8; 8], false);
    assert!(matches!(read(&f), Err(FcsError::DataOutOfRange { .. })));
}

#[test]
fn duplicate_names_are_made_unique() {
    let data: Vec<u8> = [1.0f32, 2.0].iter().flat_map(|v| v.to_le_bytes()).collect();
    let f = build(
        "FCS3.0",
        &[
            ("$PAR", "2"),
            ("$TOT", "1"),
            ("$DATATYPE", "F"),
            ("$BYTEORD", "1,2,3,4"),
            ("$P1N", "CD3"),
            ("$P2N", "CD3"),
            ("$P1B", "32"),
            ("$P2B", "32"),
        ],
        &data,
        false,
    );
    let ds = read(&f).unwrap();
    assert_eq!(ds.params[0].name, "CD3");
    assert_eq!(ds.params[1].name, "CD3_2");
    assert_eq!(ds.frame.column_by_name("CD3_2").unwrap().data, vec![2.0]);
}

#[test]
fn spillover_formats() {
    let data: Vec<u8> = [0.0f32; 3].iter().flat_map(|v| v.to_le_bytes()).collect();
    let base = |extra: (&'static str, &'static str)| {
        build(
            "FCS3.1",
            &[
                ("$PAR", "3"),
                ("$TOT", "1"),
                ("$DATATYPE", "F"),
                ("$BYTEORD", "1,2,3,4"),
                ("$P1N", "FITC"),
                ("$P2N", "PE"),
                ("$P3N", "Time"),
                ("$P1B", "32"),
                ("$P2B", "32"),
                ("$P3B", "32"),
                extra,
            ],
            &data,
            false,
        )
    };
    let s = read(&base(("$SPILLOVER", "2,FITC,PE,1,0.1,0.2,1")))
        .unwrap()
        .spillover
        .unwrap();
    assert_eq!(s.detectors, ["FITC", "PE"]);
    assert_eq!(s.values, [1.0, 0.1, 0.2, 1.0]);
    let s = read(&base(("SPILL", "2,FITC,PE,1,0.3,0,1")))
        .unwrap()
        .spillover
        .unwrap();
    assert_eq!(s.values[1], 0.3);
    let s = read(&base(("$COMP", "2,1,0.5,0.25,1")))
        .unwrap()
        .spillover
        .unwrap();
    assert_eq!(s.detectors, ["FITC", "PE"]);
    assert_eq!(s.values, [1.0, 0.5, 0.25, 1.0]);
    assert!(
        read(&base(("$SPILLOVER", "2,FITC,PE,1,0.1")))
            .unwrap()
            .spillover
            .is_none()
    );
}

fn small_frame(n: usize) -> EventFrame {
    let mut f = EventFrame::new(n);
    for (j, name) in ["FSC-A", "SSC-A", "CD3, v1"].iter().enumerate() {
        let data: Vec<f32> = (0..n)
            .map(|i| (i as f32) * 1.5 - (j as f32) * 100.0 + 0.125)
            .collect();
        f.push_column(
            ColumnMeta {
                name: (*name).into(),
                stain: (j == 2).then(|| "Marker".into()),
                range: Some(262144.0),
            },
            data,
        )
        .unwrap();
    }
    f
}

#[test]
fn write_then_read_is_bit_identical() {
    let frame = small_frame(257);
    let bytes = write_fcs(&frame, &[], &flowstate_fcs::Keywords::default());
    let ds0 = read(&bytes).unwrap();
    assert_eq!(ds0.frame.n_events(), frame.n_events());
    for (a, b) in ds0.frame.columns().iter().zip(frame.columns()) {
        assert_eq!(a.meta.name, b.meta.name);
        assert_eq!(a.data, b.data);
    }
    assert_eq!(ds0.version, "FCS3.1");
    assert_eq!(ds0.params[2].stain.as_deref(), Some("Marker"));
    let again = read(&write_fcs(&ds0.frame, &ds0.params, &ds0.keywords)).unwrap();
    assert_eq!(again.frame, ds0.frame);
}

#[test]
fn write_preserves_verbatim_keywords_and_drops_structural_ones() {
    let data: Vec<u8> = 1.0f32.to_be_bytes().to_vec();
    let f = build(
        "FCS3.0",
        &[
            ("$PAR", "1"),
            ("$TOT", "1"),
            ("$DATATYPE", "F"),
            ("$BYTEORD", "4,3,2,1"),
            ("$P1N", "X"),
            ("$P1B", "32"),
            ("$P1G", "7"),
            ("$CYT", "Fortessa X-20"),
            ("$FIL", "a-b"),
            ("CUSTOM", "keep me"),
        ],
        &data,
        false,
    );
    let mut ds = read(&f).unwrap();
    ds.keywords.insert("$CYT", "Fortessa X/20".into());
    ds.keywords.insert("$FIL", "a|b".into());
    let out = read(&write_fcs(&ds.frame, &ds.params, &ds.keywords)).unwrap();
    assert_eq!(out.keywords.get("$CYT"), Some("Fortessa X/20"));
    assert_eq!(out.keywords.get("$FIL"), Some("a|b"));
    assert_eq!(out.keywords.get("custom"), Some("keep me"));
    assert_eq!(out.keywords.get("$BYTEORD"), Some("1,2,3,4"));
    assert_eq!(out.keywords.get("$P1G"), None);
    assert_eq!(
        out.frame.column(0).unwrap().data,
        ds.frame.column(0).unwrap().data
    );
}

#[test]
fn csv_has_header_and_rows() {
    let csv = write_csv(&small_frame(2));
    let mut lines = csv.lines();
    assert_eq!(lines.next(), Some("FSC-A,SSC-A,\"CD3, v1\""));
    assert_eq!(lines.next(), Some("0.125,-99.875,-199.875"));
    assert_eq!(csv.lines().count(), 3);
}

#[test]
fn zero_events_round_trip() {
    let frame = small_frame(0);
    let ds = read(&write_fcs(&frame, &[], &flowstate_fcs::Keywords::default())).unwrap();
    assert_eq!(ds.frame.n_events(), 0);
    assert_eq!(ds.frame.n_columns(), 3);
}

proptest! {
    #[test]
    fn random_frames_round_trip(n in 0usize..64, cols in 1usize..6, seed in any::<u64>()) {
        let mut rng = seed;
        let mut next = move || { rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); rng };
        let mut f = EventFrame::new(n);
        for j in 0..cols {
            let data: Vec<f32> = (0..n).map(|_| f32::from_bits((next() >> 32) as u32)).map(|v| if v.is_finite() { v } else { 0.5 }).collect();
            f.push_column(ColumnMeta { name: format!("P{j}"), stain: None, range: None }, data).unwrap();
        }
        let ds = read(&write_fcs(&f, &[], &flowstate_fcs::Keywords::default())).unwrap();
        for (a, b) in ds.frame.columns().iter().zip(f.columns()) {
            prop_assert_eq!(a.data.iter().map(|v| v.to_bits()).collect::<Vec<_>>(), b.data.iter().map(|v| v.to_bits()).collect::<Vec<_>>());
        }
    }

    #[test]
    fn truncated_or_corrupted_bytes_never_panic(cut in 0usize..2000, flips in proptest::collection::vec((0usize..2000, any::<u8>()), 0..8)) {
        let valid = write_fcs(&small_frame(40), &[], &flowstate_fcs::Keywords::default());
        let mut b = valid[..cut.min(valid.len())].to_vec();
        for (i, v) in flips { if let Some(x) = b.get_mut(i) { *x = v; } }
        let _ = read(&b);
    }

    #[test]
    fn arbitrary_bytes_never_panic(bytes in proptest::collection::vec(any::<u8>(), 0..400)) {
        let _ = read(&bytes);
        let mut with_magic = b"FCS3.1    ".to_vec();
        with_magic.extend_from_slice(&bytes);
        let _ = read(&with_magic);
    }
}

// ---- public fixtures cross-checked against flowio (scripts/gen-golden-fcs.py) ----

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures")
}

fn golden(name: &str) -> Vec<f32> {
    let b = std::fs::read(root().join("golden/fcs").join(format!("{name}.f32"))).unwrap();
    b.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect()
}

fn check_fixture(name: &str, tot: usize, par: usize) {
    let bytes = std::fs::read(root().join("fcs/small").join(name)).unwrap();
    let ds = read(&bytes).unwrap_or_else(|e| panic!("{name}: {e}"));
    assert_eq!(ds.frame.n_events(), tot, "{name} $TOT");
    assert_eq!(ds.frame.n_columns(), par, "{name} $PAR");
    let g = golden(name);
    let n = g.len() / par;
    for (j, c) in ds.frame.columns().iter().enumerate() {
        for i in 0..n {
            let (mine, theirs) = (c.data[i], g[j * n + i]);
            let ok = if ds.params[j].log_decoded {
                (mine - theirs).abs() <= 1e-6 * theirs.abs().max(1.0)
            } else {
                mine == theirs
            };
            assert!(
                ok,
                "{name} col {j} ({}) event {i}: {mine} vs {theirs}",
                c.meta.name
            );
        }
    }
}

#[test]
fn fixture_cyflow_cube_8() {
    check_fixture("cyflow_cube_8.fcs", 725, 10);
}
#[test]
fn fixture_facscalibur_hts_fcs20_log_decoded() {
    check_fixture("facscalibur_hts.fcs", 37395, 8);
}
#[test]
fn fixture_fortessa_fcs30_with_spill() {
    check_fixture("fortessa_fcs30.fcs", 11585, 11);
}
#[test]
fn fixture_miltenyi_fcs20() {
    check_fixture("miltenyi_fcs20.fcs", 10000, 16);
}
#[test]
fn fixture_test_comp_example() {
    check_fixture("test_comp_example.fcs", 10703, 18);
    let ds = read(&std::fs::read(root().join("fcs/small/test_comp_example.fcs")).unwrap()).unwrap();
    let s = ds.spillover.expect("spillover");
    assert_eq!(s.values.len(), s.detectors.len() * s.detectors.len());
    assert!(
        s.detectors
            .iter()
            .all(|d| ds.frame.column_by_name(d).is_some())
    );
}
#[test]
fn fixture_variable_int_mixed_widths_and_log() {
    check_fixture("variable_int_example.fcs", 2, 26);
}
#[test]
fn fixture_header_offset_discrepancy_still_reads() {
    let bytes =
        std::fs::read(root().join("fcs/small/data_start_offset_discrepancy_example.fcs")).unwrap();
    let ds = read(&bytes).unwrap();
    assert_eq!(ds.frame.n_events(), 2);
    assert!(ds.warnings.iter().any(|w| w.contains("DATA start differs")));
    let ok =
        read(&std::fs::read(root().join("fcs/small/variable_int_example.fcs")).unwrap()).unwrap();
    assert_eq!(ds.frame, ok.frame);
}

#[test]
fn streamed_decode_matches_whole_file_read_for_any_piece_size() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fcs/small");
    let mut n = 0;
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let bytes = std::fs::read(&path).unwrap();
        let Ok(whole) = read(&bytes) else { continue };
        n += 1;
        for piece in [1usize, 7, 4096, 1 << 20] {
            // only the head (HEADER + TEXT) and the DATA range are handed over
            let head_len = bytes.len().min(64 * 1024);
            let mut d = flowstate_fcs::Decoder::begin(&bytes[..head_len], bytes.len()).unwrap();
            let (a, b) = d.data_range();
            assert_eq!(d.n_events(), whole.frame.n_events());
            for chunk in bytes[a..b].chunks(piece) {
                d.push(chunk);
            }
            let s = d.finish().unwrap();
            assert_eq!(s.params, whole.params, "{path:?}");
            assert_eq!(s.spillover, whole.spillover, "{path:?}");
            for (x, y) in s.frame.columns().iter().zip(whole.frame.columns()) {
                assert_eq!(x.meta.name, y.meta.name);
                assert!(
                    x.data
                        .iter()
                        .zip(&y.data)
                        .all(|(p, q)| p.to_bits() == q.to_bits()),
                    "{path:?} {}",
                    x.meta.name
                );
            }
        }
    }
    assert!(n >= 5);
}

#[test]
fn streamed_decode_reports_missing_data() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fcs/small");
    let bytes = std::fs::read(dir.join("test_data_diamond_01.fcs")).unwrap();
    let mut d = flowstate_fcs::Decoder::begin(&bytes, bytes.len()).unwrap();
    let (a, b) = d.data_range();
    d.push(&bytes[a..b - 3]);
    assert!(matches!(d.finish(), Err(FcsError::DataOutOfRange { .. })));
}

#[test]
fn streamed_decode_can_keep_every_kth_event() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fcs/small");
    let bytes = std::fs::read(dir.join("test_data_diamond_01.fcs")).unwrap();
    let whole = read(&bytes).unwrap();
    let mut d = flowstate_fcs::Decoder::begin(&bytes, bytes.len())
        .unwrap()
        .every(7);
    let (a, b) = d.data_range();
    for c in bytes[a..b].chunks(999) {
        d.push(c);
    }
    let s = d.finish().unwrap();
    let n = whole.frame.n_events();
    assert_eq!(s.frame.n_events(), n.div_ceil(7));
    for (x, y) in s.frame.columns().iter().zip(whole.frame.columns()) {
        let want: Vec<f32> = y.data.iter().step_by(7).copied().collect();
        assert_eq!(x.data, want);
    }
}

/// `n_params` float channels named P1..Pn, `events` rows, values `row * 10 + col`.
fn float_file(par_kw: usize, cols: usize, events: usize) -> Vec<u8> {
    let mut data = Vec::new();
    for r in 0..events {
        for c in 0..cols {
            data.extend_from_slice(&((r * 10 + c) as f32).to_le_bytes());
        }
    }
    let names: Vec<(String, String)> = (1..=cols)
        .flat_map(|i| {
            [
                (format!("$P{i}N"), format!("P{i}")),
                (format!("$P{i}B"), "32".into()),
            ]
        })
        .collect();
    let (par, tot) = (par_kw.to_string(), events.to_string());
    let mut kws: Vec<(&str, &str)> = vec![
        ("$PAR", &par),
        ("$TOT", &tot),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
    ];
    kws.extend(names.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    build("FCS3.1", &kws, &data, true)
}

#[test]
fn par_disagreeing_with_the_data_segment_is_refused() {
    let ok = read(&float_file(8, 8, 50)).unwrap();
    assert_eq!(ok.frame.n_columns(), 8);
    let err = read(&float_file(6, 8, 50)).unwrap_err();
    assert!(matches!(err, FcsError::ParamMismatch { n_params: 6, .. }));
    let msg = err.to_string();
    assert!(msg.contains("header says 6 parameters"), "{msg}");
    assert!(msg.contains("that is 8 parameters"), "{msg}");
}

#[test]
fn truncated_data_says_how_much_is_present() {
    let f = float_file(8, 8, 50);
    let cut = &f[..f.len() - 400];
    let msg = read(cut).unwrap_err().to_string();
    assert!(
        msg.contains("the file is truncated (expected 1,600 bytes of data, found 1,200"),
        "{msg}"
    );
    let msg = read(&f[..58]).unwrap_err().to_string();
    assert!(msg.contains("truncated"), "{msg}");
}

#[test]
fn non_finite_values_are_reported_per_channel() {
    let mut data = Vec::new();
    for r in 0..4 {
        let a = if r == 1 { f32::INFINITY } else { r as f32 };
        data.extend_from_slice(&a.to_le_bytes());
        data.extend_from_slice(&f32::NAN.to_le_bytes());
    }
    let kws = [
        ("$PAR", "2"),
        ("$TOT", "4"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$P1N", "CD4"),
        ("$P1B", "32"),
        ("$P2N", "CD19"),
        ("$P2B", "7"),
    ];
    let ds = read(&build("FCS3.1", &kws, &data, true)).unwrap();
    let w = ds.warnings.join("\n");
    assert!(w.contains("CD4: 1 event has NaN or infinite values"), "{w}");
    assert!(w.contains("CD19: all values are NaN or infinite"), "{w}");
    assert!(
        w.contains("CD19: $P2B=7 disagrees with 32-bit float"),
        "{w}"
    );
}

#[test]
fn group_separates_thousands() {
    assert_eq!(flowstate_fcs::group(0), "0");
    assert_eq!(flowstate_fcs::group(999), "999");
    assert_eq!(flowstate_fcs::group(1000), "1,000");
    assert_eq!(flowstate_fcs::group(2_000_000_000), "2,000,000,000");
}

#[test]
fn begindata_disagreeing_with_the_header_is_named() {
    let mut f = float_file(2, 2, 10);
    // move $BEGINDATA (and the header's data offsets) past the end of the file
    let s = String::from_utf8_lossy(&f).to_string();
    let b: usize = s[26..34].trim().parse().unwrap();
    let off = s.find(&format!("$BEGINDATA/{b}/")).unwrap() + "$BEGINDATA/".len();
    let shifted = format!("{:0>w$}", b + 3, w = b.to_string().len());
    f[off..off + shifted.len()].copy_from_slice(shifted.as_bytes());
    let h = format!("{:>8}", b + 3);
    f[26..34].copy_from_slice(h.as_bytes());
    // header now agrees with TEXT: plain truncation
    assert!(matches!(read(&f), Err(FcsError::DataOutOfRange { .. })));
    f[26..34].copy_from_slice(format!("{:>8}", b + 200).as_bytes());
    let msg = read(&f).unwrap_err().to_string();
    assert!(msg.contains("$BEGINDATA says"), "{msg}");
}

#[test]
#[allow(clippy::excessive_precision)] // 95440.3125 is exactly representable in f32; that is the point
fn csv_values_keep_full_f32_precision() {
    // %.9g: nine significant digits round-trip every f32 exactly
    for (v, want) in [
        (95440.3125_f32, "95440.3125"),
        (0.1_f32, "0.100000001"),
        (-1.5e-7_f32, "-1.50000005e-7"),
        (262144.0_f32, "262144"),
        (0.0_f32, "0"),
        (1.0e10_f32, "1e10"),
        (123456.79_f32, "123456.789"),
    ] {
        assert_eq!(format_g9(f64::from(v)), want, "{v}");
        assert_eq!(format_g9(f64::from(v)).parse::<f32>().unwrap(), v);
    }
    // any f32 pattern survives write -> parse
    let mut bits = 0x3f80_0001_u32;
    for _ in 0..2000 {
        bits = bits.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let v = f32::from_bits(bits);
        if v.is_finite() {
            assert_eq!(
                format_g9(f64::from(v)).parse::<f32>().unwrap().to_bits(),
                v.to_bits()
            );
        }
    }
}

#[test]
fn csv_time_in_seconds_or_ticks() {
    let mut f = EventFrame::new(2);
    for (name, d) in [
        ("Time", vec![100.0_f32, 12_345.0]),
        ("FSC-A", vec![1.0, 2.0]),
    ] {
        f.push_column(
            ColumnMeta {
                name: name.into(),
                stain: None,
                range: Some(262144.0),
            },
            d,
        )
        .unwrap();
    }
    let secs = write_csv_with(&f, Some(("Time", 0.01)));
    let mut l = secs.lines();
    assert_eq!(l.next(), Some("Time (s),FSC-A"));
    assert_eq!(l.next(), Some("1,1"));
    assert_eq!(l.next(), Some("123.45,2"));
    let ticks = write_csv(&f);
    assert_eq!(ticks.lines().next(), Some("Time,FSC-A"));
    assert_eq!(ticks.lines().nth(2), Some("12345,2"));
}

#[test]
fn text_end_that_overlaps_the_first_data_byte_is_clamped() {
    // The CyTOF software writes a TEXT end equal to the DATA begin; the first data byte must not
    // be read as a dangling keyword.
    let data: Vec<u8> = [1.5f32, 2.5].iter().flat_map(|v| v.to_le_bytes()).collect();
    let mut f = build(
        "FCS3.0",
        &[
            ("$PAR", "1"),
            ("$TOT", "2"),
            ("$DATATYPE", "F"),
            ("$BYTEORD", "1,2,3,4"),
            ("$MODE", "L"),
            ("$P1N", "A"),
            ("$P1B", "32"),
            ("$P1R", "10"),
            ("$P1E", "0,0"),
        ],
        &data,
        false,
    );
    // Header text_end (bytes 18..26) becomes the data begin (bytes 26..34).
    let begin = f[26..34].to_vec();
    f[18..26].copy_from_slice(&begin);
    let ds = read(&f).unwrap();
    assert_eq!(col(&ds, 0), &[1.5, 2.5]);
}
