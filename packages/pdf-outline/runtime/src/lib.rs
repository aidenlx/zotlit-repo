//! Scores the lines of one page with the line network and the trees.
//! The build is reproducible, and the binary in `model/` holds the line numbers of this file.
mod matrix;
mod model;

use core::arch::wasm32::*;
use model::{Model, Norm};
use std::cell::RefCell;

const H: usize = 96;
const MAX: usize = 260;
const HEAD: usize = H / 4;
const OUT: usize = 12;
const MAX_MODEL_BYTES: usize = 440_000;

fn normalize(norm: &Norm, x: &mut [f32]) {
    for row in x.as_chunks_mut::<H>().0 {
        let mean = row.iter().sum::<f32>() / H as f32;
        let variance = row.iter().map(|a| (a - mean) * (a - mean)).sum::<f32>() / H as f32;
        let gain = (variance + 1e-5).sqrt().recip();
        for (i, v) in row.iter_mut().enumerate() {
            *v = (*v - mean) * gain * norm.gamma[i] + norm.beta[i];
        }
    }
}

fn residual(x: &mut [f32], delta: &[f32]) {
    for (v, update) in x.iter_mut().zip(delta) {
        *v += update;
    }
}

fn gelu(x: &mut [f32]) {
    for v in x {
        let t = 1. / (1. + 0.2316419 * v.abs());
        let tail = t
            * (0.31938154 + t * (-0.35656378 + t * (1.7814779 + t * (-1.821256 + t * 1.3302745))));
        let p = 0.3989423 * (-0.5 * *v * *v).exp() * tail;
        *v *= if *v < 0. { p } else { 1. - p };
    }
}

fn attention(n: usize, qkv: &[f32], y: &mut [f32]) {
    assert!(qkv.len() >= n * 3 * H && y.len() >= n * H && n <= MAX);
    let mut scores = [0.; MAX];
    let scores = &mut scores[..n];
    for h in 0..4 {
        let base = h * HEAD;
        unsafe {
            let q = qkv.as_ptr().add(base);
            let key = q.add(H);
            let value = key.add(H);
            for i in 0..n {
                let query = q.add(i * 3 * H);
                let mut max = f32::NEG_INFINITY;
                for (j, score) in scores.iter_mut().enumerate() {
                    let k = key.add(j * 3 * H);
                    let mut dot = f32x4_splat(0.);
                    for v in (0..HEAD).step_by(4) {
                        let a = v128_load(query.add(v).cast());
                        let b = v128_load(k.add(v).cast());
                        dot = f32x4_add(dot, f32x4_mul(a, b));
                    }
                    *score = (f32x4_extract_lane::<0>(dot)
                        + f32x4_extract_lane::<1>(dot)
                        + f32x4_extract_lane::<2>(dot)
                        + f32x4_extract_lane::<3>(dot))
                        / (HEAD as f32).sqrt();
                    max = max.max(*score);
                }
                let mut total = 0.;
                for s in scores.iter_mut() {
                    *s = (*s - max).exp();
                    total += *s;
                }
                let mut out = [f32x4_splat(0.); HEAD / 4];
                for (j, score) in scores.iter().enumerate() {
                    let weight = f32x4_splat(*score / total);
                    let v = value.add(j * 3 * H);
                    for (lane, a) in out.iter_mut().enumerate() {
                        *a = f32x4_add(*a, f32x4_mul(weight, v128_load(v.add(4 * lane).cast())));
                    }
                }
                let dest = y.as_mut_ptr().add(i * H + base);
                for (lane, a) in out.iter().enumerate() {
                    v128_store(dest.add(4 * lane).cast(), *a);
                }
            }
        }
    }
}

struct Workspace {
    x: Vec<f32>,
    y: Vec<f32>,
    hidden: Vec<f32>,
    a: Vec<f32>,
    b: Vec<f32>,
}

impl Workspace {
    fn new(dim: usize) -> Self {
        Self {
            x: vec![0.; MAX * dim],
            y: vec![0.; MAX * OUT],
            hidden: vec![0.; (MAX + 4) * H],
            a: vec![0.; MAX * 2 * H],
            b: vec![0.; MAX * 3 * H],
        }
    }

    fn run(&mut self, m: &Model, n: usize, tree_only: bool) {
        let Self { x, y, hidden, a, b } = self;
        let width = m.dim;
        for (row, outputs) in x
            .chunks_exact(width)
            .zip(y.as_chunks_mut::<OUT>().0)
            .take(n)
        {
            if tree_only {
                outputs[..11].fill(f32::NAN);
            }
            outputs[11] = m.trees.predict(row);
        }
        if tree_only {
            return;
        }
        let len = n * H;
        for row in 0..n {
            for i in 0..width {
                let p = row * width + i;
                a[p] = ((x[p].clamp(-50., 50.) - m.mean[i]) / m.scale[i]).clamp(-8., 8.);
            }
        }
        let h = &mut hidden[2 * H..];
        m.input.apply(n, a, h);
        normalize(&m.first, &mut h[..len]);
        gelu(&mut h[..len]);
        h[len..len + 2 * H].fill(0.);
        for (conv, norm) in &m.conv {
            conv.apply(n, hidden, a);
            gelu(&mut a[..len]);
            let h = &mut hidden[2 * H..2 * H + len];
            residual(h, a);
            normalize(norm, h);
        }
        let h = &mut hidden[2 * H..];
        for enc in &m.encoders {
            a[..len].copy_from_slice(&h[..len]);
            normalize(&enc.norm1, &mut a[..len]);
            enc.qkv.apply(n, a, b);
            attention(n, b, a);
            enc.projection.apply(n, a, b);
            residual(&mut h[..len], b);

            a[..len].copy_from_slice(&h[..len]);
            normalize(&enc.norm2, &mut a[..len]);
            enc.up.apply(n, a, b);
            gelu(&mut b[..len * 2]);
            enc.down.apply(n, b, a);
            residual(&mut h[..len], a);
        }
        normalize(&m.last, &mut h[..len]);
        m.binary.apply(n, h, a);
        m.layout.apply(n, h, b);
        for i in 0..n {
            let start = i * OUT;
            let cls = i * m.layout.stride;
            y[start] = a[i * m.binary.stride];
            y[start + 1..start + 11].copy_from_slice(&b[cls..cls + 10]);
        }
    }
}

thread_local! {
    static ENGINE: RefCell<Option<(Model, Workspace)>> = const {RefCell::new(None)};
    static STAGING: RefCell<Vec<u8>> = RefCell::new(vec![0; MAX_MODEL_BYTES]);
}

#[unsafe(no_mangle)]
pub fn staging(size: usize) -> *mut u8 {
    if size > MAX_MODEL_BYTES {
        return core::ptr::null_mut();
    }
    STAGING.with_borrow_mut(|b| b.as_mut_ptr())
}

#[unsafe(no_mangle)]
pub fn init(net_len: usize, tree_len: usize) -> usize {
    if net_len > MAX_MODEL_BYTES || tree_len > MAX_MODEL_BYTES - net_len {
        return 0;
    }
    let model =
        STAGING.with_borrow(|b| Model::parse(&b[..net_len], &b[net_len..net_len + tree_len]));
    let Ok(m) = model else {
        return 0;
    };
    let dim = m.dim;
    ENGINE.set(Some((m, Workspace::new(dim))));
    dim
}

#[unsafe(no_mangle)]
pub fn input() -> *mut f32 {
    ENGINE.with_borrow_mut(|e| e.as_mut().unwrap().1.x.as_mut_ptr())
}

#[unsafe(no_mangle)]
pub fn output() -> *const f32 {
    ENGINE.with_borrow(|e| e.as_ref().unwrap().1.y.as_ptr())
}

#[unsafe(no_mangle)]
pub fn run(n: usize, tree_only: bool) {
    assert!((1..=MAX).contains(&n));
    ENGINE.with_borrow_mut(|e| {
        let (model, workspace) = e.as_mut().unwrap();
        workspace.run(model, n, tree_only);
    })
}
