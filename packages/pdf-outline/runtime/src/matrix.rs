use core::arch::wasm32::*;

pub struct Matrix {
    pub input: usize,
    pub k: usize,
    pub stride: usize,
    pub packed: Vec<f32>,
    pub bias: Vec<f32>,
}

impl Matrix {
    pub fn apply(&self, n: usize, x: &[f32], y: &mut [f32]) {
        let rows = n.next_multiple_of(4);
        let width = self.input * self.k;
        let out = self.stride;
        assert!(x.len() >= (rows + self.k - 1) * self.input && y.len() >= rows * out);
        assert!(
            self.packed.len() == width * out && self.bias.len() == out && out.is_multiple_of(8)
        );
        unsafe {
            for col in (0..out).step_by(8) {
                let packed = self.packed.as_ptr().add(col * width);
                let bias = self.bias.as_ptr().add(col);
                for row in (0..rows).step_by(4) {
                    let mut lo = [v128_load(bias.cast()); 4];
                    let mut hi = [v128_load(bias.add(4).cast()); 4];
                    let start = x.as_ptr().add(row * self.input);
                    for i in 0..width {
                        let weights = packed.add(i * 8);
                        let a = v128_load(weights.cast());
                        let b = v128_load(weights.add(4).cast());
                        for j in 0..4 {
                            let value = f32x4_splat(*start.add(j * self.input + i));
                            lo[j] = f32x4_add(lo[j], f32x4_mul(value, a));
                            hi[j] = f32x4_add(hi[j], f32x4_mul(value, b));
                        }
                    }
                    for j in 0..4 {
                        let dest = y.as_mut_ptr().add((row + j) * out + col);
                        v128_store(dest.cast(), lo[j]);
                        v128_store(dest.add(4).cast(), hi[j]);
                    }
                }
            }
        }
    }
}
