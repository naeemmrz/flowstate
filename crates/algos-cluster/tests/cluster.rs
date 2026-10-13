mod helpers;
use flowstate_algos_cluster::*;
use helpers::{blobs, no_progress};
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;

const N: usize = 800;
const D: usize = 8;

fn data() -> (Vec<f32>, Vec<u32>) {
    blobs(N, D, 4, 1.0, 8.0, 7)
}

#[test]
fn kmeans_recovers_blobs_and_is_deterministic() {
    let (x, truth) = data();
    let a = kmeans(&x, N, D, 4, 1, 100, &mut no_progress()).unwrap();
    let b = kmeans(&x, N, D, 4, 1, 100, &mut no_progress()).unwrap();
    assert_eq!(a, b);
    assert!(adjusted_rand_index(&a, &truth) >= 0.95);
}

#[test]
fn kmeans_edge_cases() {
    let (x, _) = data();
    // k > n is clamped: every event its own cluster.
    let tiny = &x[..3 * D];
    let km = kmeans_full(tiny, 3, D, 10, 1, 10, &mut no_progress()).unwrap();
    assert_eq!(km.k, 3);
    let mut l = km.labels.clone();
    l.sort_unstable();
    assert_eq!(l, vec![0, 1, 2]);
    // identical points with k = 2 must not loop or panic
    let same = vec![1.0f32; 5 * 2];
    let km = kmeans_full(&same, 5, 2, 2, 1, 10, &mut no_progress()).unwrap();
    assert_eq!(km.labels.len(), 5);
    assert!(matches!(
        kmeans(&x, N, D, 0, 1, 10, &mut no_progress()),
        Err(ClusterError::InvalidParam(_))
    ));
}

#[test]
fn nan_and_shape_are_typed_errors() {
    let (mut x, _) = data();
    x[5 * D + 3] = f32::NAN;
    assert_eq!(
        kmeans(&x, N, D, 4, 1, 10, &mut no_progress()),
        Err(ClusterError::NonFinite { row: 5, col: 3 })
    );
    assert!(matches!(
        flowsom(&x, N, D, &FlowSomParams::default(), 1, &mut no_progress()),
        Err(ClusterError::NonFinite { .. })
    ));
    assert!(matches!(
        phenograph(
            &x[..10],
            N,
            D,
            &PhenoGraphParams::default(),
            1,
            &mut no_progress()
        ),
        Err(ClusterError::Shape { .. })
    ));
}

#[test]
fn constant_columns_are_fine() {
    let (mut x, truth) = data();
    for i in 0..N {
        x[i * D + 2] = 3.0;
    }
    let l = kmeans(&x, N, D, 4, 1, 100, &mut no_progress()).unwrap();
    assert!(adjusted_rand_index(&l, &truth) >= 0.95);
}

#[test]
fn cancel_surfaces_as_error() {
    let (x, _) = data();
    let mut stop = |_f: f32| false;
    assert_eq!(
        kmeans(&x, N, D, 4, 1, 10, &mut stop),
        Err(ClusterError::Cancelled)
    );
    assert!(matches!(
        flowsom(&x, N, D, &FlowSomParams::default(), 1, &mut stop),
        Err(ClusterError::Cancelled)
    ));
}

#[test]
fn flowsom_metaclusters_recover_blobs() {
    let (x, truth) = data();
    let p = FlowSomParams::default();
    let som = flowsom(&x, N, D, &p, 3, &mut no_progress()).unwrap();
    assert_eq!(som.codes.len(), 100 * D);
    assert_eq!(som.counts.iter().sum::<u32>() as usize, N);
    assert_eq!(som.mst.len(), 99);
    assert_eq!(som.layout.len(), 100);
    assert!(
        som.layout
            .iter()
            .all(|p| p.iter().all(|v| (0.0..=1.0).contains(v)))
    );
    let meta = som.metacluster(4).unwrap();
    let ev = som.event_labels(&meta);
    assert!(adjusted_rand_index(&ev, &truth) >= 0.95, "hac ari");
    let cons = som
        .metacluster_consensus(4, 30, 5, &mut no_progress())
        .unwrap();
    let ev = som.event_labels(&cons);
    assert!(adjusted_rand_index(&ev, &truth) >= 0.95, "consensus ari");
    // determinism
    let again = flowsom(&x, N, D, &p, 3, &mut no_progress()).unwrap();
    assert_eq!(som, again);
}

#[test]
fn flowsom_small_n_and_grid() {
    let (x, _) = data();
    let p = FlowSomParams {
        xdim: 3,
        ydim: 2,
        rlen: 5,
        ..Default::default()
    };
    let som = flowsom(&x[..4 * D], 4, D, &p, 1, &mut no_progress()).unwrap();
    assert_eq!(som.n_nodes(), 6);
    assert_eq!(som.assignments.len(), 4);
    assert_eq!(som.metacluster(100).unwrap().len(), 6);
}

#[test]
fn phenograph_recovers_blobs() {
    let (x, truth) = data();
    let res = phenograph(
        &x,
        N,
        D,
        &PhenoGraphParams::default(),
        11,
        &mut no_progress(),
    )
    .unwrap();
    assert!(adjusted_rand_index(&res.labels, &truth) >= 0.95, "ari");
    assert!(res.modularity > 0.5);
    let again = phenograph(
        &x,
        N,
        D,
        &PhenoGraphParams::default(),
        11,
        &mut no_progress(),
    )
    .unwrap();
    assert_eq!(res, again);
}

#[test]
fn phenograph_k_larger_than_n_is_clamped() {
    let (x, _) = data();
    let res = phenograph(
        &x[..10 * D],
        10,
        D,
        &PhenoGraphParams {
            k: 30,
            resolution: 1.0,
        },
        1,
        &mut no_progress(),
    )
    .unwrap();
    assert_eq!(res.k, 9);
    assert_eq!(res.labels.len(), 10);
}

#[test]
fn louvain_finds_planted_partition() {
    let (groups, size) = (4usize, 25usize);
    let n = groups * size;
    let mut r = ChaCha8Rng::seed_from_u64(99);
    let mut edges = Vec::new();
    for i in 0..n {
        for j in i + 1..n {
            let same = i / size == j / size;
            let p = if same { 0.5 } else { 0.01 };
            if r.random_range(0.0..1.0) < p {
                edges.push((i as u32, j as u32, 1.0));
            }
        }
    }
    let g = Graph::from_edges(n, &edges);
    let truth: Vec<u32> = (0..n).map(|i| (i / size) as u32).collect();
    let (labels, q) = louvain(&g, 1.0, 5, &mut no_progress()).unwrap();
    assert!(adjusted_rand_index(&labels, &truth) >= 0.95);
    let planted = modularity(&g, &truth, 1.0);
    assert!(q >= planted - 1e-9, "q={q} planted={planted}");
    assert!((q - modularity(&g, &labels, 1.0)).abs() < 1e-12);
}

#[test]
fn louvain_modularity_matches_hand_computation() {
    // two triangles joined by one edge
    let e = [(0, 1), (1, 2), (0, 2), (3, 4), (4, 5), (3, 5), (2, 3)].map(|(a, b)| (a, b, 1.0));
    let g = Graph::from_edges(6, &e);
    let q = modularity(&g, &[0, 0, 0, 1, 1, 1], 1.0);
    // m = 7; each community: inside 3, degree sum 7 -> 2*(3/7 - (7/14)^2)
    assert!((q - 2.0 * (3.0 / 7.0 - 0.25)).abs() < 1e-12);
    let (labels, _) = louvain(&g, 1.0, 1, &mut no_progress()).unwrap();
    assert_eq!(labels, vec![0, 0, 0, 1, 1, 1]);
}

#[test]
fn summaries_and_mem() {
    let (x, truth) = data();
    let s = cluster_medians(&x, N, D, &truth).unwrap();
    assert_eq!(s.n_clusters, 4);
    assert_eq!(s.counts, vec![200; 4]);
    // cluster 1 is shifted by +8 in dim 0 (bit 0 set) relative to cluster 0
    assert!((s.medians[D] - s.medians[0] - 8.0).abs() < 1.0);
    let m = mem_scores(&x, N, D, &truth).unwrap();
    assert!(m.scores[D] > 0.0, "enriched marker is positive");
    assert!(m.scores.iter().all(|v| (-10.0..=10.0).contains(v)));
    assert!(cluster_medians(&x, N, D, &truth[..5]).is_err());
}

#[test]
fn ari_reference_values() {
    assert_eq!(adjusted_rand_index(&[0, 0, 1, 1], &[1, 1, 0, 0]), 1.0);
    // classic example: a=[0,0,1,1], b=[0,0,1,2] -> ARI = 0.5714285714
    let v = adjusted_rand_index(&[0, 0, 1, 1], &[0, 0, 1, 2]);
    assert!((v - 4.0 / 7.0).abs() < 1e-12, "{v}");
}
