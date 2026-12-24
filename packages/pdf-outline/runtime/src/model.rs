use crate::{H, matrix::Matrix};

type Result<T> = std::result::Result<T, ()>;

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (head, tail) = self.0.split_at_checked(n).ok_or(())?;
        self.0 = tail;
        Ok(head)
    }

    fn word(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }

    fn float(&mut self) -> Result<f32> {
        let x = f32::from_bits(self.word()?);
        x.is_finite().then_some(x).ok_or(())
    }

    fn floats(&mut self, n: usize) -> Result<Vec<f32>> {
        (0..n).map(|_| self.float()).collect()
    }

    fn half(&mut self) -> Result<f32> {
        let bits = u16::from_le_bytes(self.take(2)?.try_into().unwrap()) as u32;
        let sign = (bits & 0x8000) << 16;
        let mantissa = bits & 1023;
        Ok(match bits >> 10 & 31 {
            0 => f32::from_bits(sign | 0x3f800000) * mantissa as f32 / 16777216.,
            31 => return Err(()),
            exp => f32::from_bits(sign | ((exp + 112) << 23) | (mantissa << 13)),
        })
    }

    fn norm(&mut self) -> Result<Norm> {
        let mut gamma = [0.; H];
        let mut beta = [0.; H];
        for x in gamma.iter_mut().chain(&mut beta) {
            *x = self.half()?;
        }
        Ok(Norm { gamma, beta })
    }

    fn linear(&mut self, input: usize, output: usize, k: usize) -> Result<Matrix> {
        let scales = self.floats(output)?;
        if scales.iter().any(|s| *s <= 0.) {
            return Err(());
        }
        let bytes = self.take(output * input * k)?;
        let stride = output.next_multiple_of(8);
        let mut packed = vec![0.; stride * input * k];
        let mut bias = vec![0.; stride];
        for o in 0..output {
            bias[o] = self.half()?;
            for i in 0..input {
                for offset in 0..k {
                    let q = bytes[(o * input + i) * k + offset] as i8;
                    let p = ((o / 8 * k + offset) * input + i) * 8 + o % 8;
                    packed[p] = scales[o] * q as f32;
                }
            }
        }
        Ok(Matrix {
            input,
            k,
            stride,
            packed,
            bias,
        })
    }

    fn encoder(&mut self) -> Result<Encoder> {
        Ok(Encoder {
            qkv: self.linear(H, H * 3, 1)?,
            projection: self.linear(H, H, 1)?,
            up: self.linear(H, H * 2, 1)?,
            down: self.linear(H * 2, H, 1)?,
            norm1: self.norm()?,
            norm2: self.norm()?,
        })
    }
}

pub struct Norm {
    pub gamma: [f32; H],
    pub beta: [f32; H],
}

pub struct Encoder {
    pub qkv: Matrix,
    pub projection: Matrix,
    pub up: Matrix,
    pub down: Matrix,
    pub norm1: Norm,
    pub norm2: Norm,
}

pub struct Model {
    pub dim: usize,
    pub mean: Vec<f32>,
    pub scale: Vec<f32>,
    pub input: Matrix,
    pub first: Norm,
    pub conv: [(Matrix, Norm); 2],
    pub encoders: [Encoder; 3],
    pub last: Norm,
    pub binary: Matrix,
    pub layout: Matrix,
    pub trees: Forest,
}

impl Model {
    pub fn parse(net: &[u8], tree: &[u8]) -> Result<Self> {
        let mut r = Reader(net);
        if r.take(4)? != b"PLN1" {
            return Err(());
        }
        let dim = r.word()? as usize;
        if !matches!(dim, 124 | 130) {
            return Err(());
        }
        let model = Self {
            dim,
            mean: r.floats(dim)?,
            scale: r.floats(dim)?,
            input: r.linear(dim, H, 1)?,
            first: r.norm()?,
            conv: [
                (r.linear(H, H, 5)?, r.norm()?),
                (r.linear(H, H, 5)?, r.norm()?),
            ],
            encoders: [r.encoder()?, r.encoder()?, r.encoder()?],
            last: r.norm()?,
            binary: r.linear(H, 1, 1)?,
            layout: r.linear(H, 10, 1)?,
            trees: Forest::parse(tree, dim)?,
        };
        if !r.0.is_empty() || model.scale.iter().any(|s| *s <= 0.) {
            return Err(());
        }
        Ok(model)
    }
}

pub struct Forest {
    base: f32,
    trees: Vec<Vec<Node>>,
}

struct Node {
    feature: u32,
    value: f32,
    left: u32,
    right: u32,
}

impl Forest {
    fn parse(data: &[u8], dim: usize) -> Result<Self> {
        let mut r = Reader(data);
        if r.take(4)? != b"GBD1" || r.word()? as usize != dim {
            return Err(());
        }
        let count = r.word()?;
        if !(1..=150).contains(&count) {
            return Err(());
        }
        let base = r.float()?;
        let mut trees = Vec::new();
        for _ in 0..count {
            let n = r.word()?;
            if !(1..=29).contains(&n) {
                return Err(());
            }
            let mut tree = Vec::new();
            for i in 0..n {
                let feature = r.word()?;
                let value = r.float()?;
                let left = r.word()?;
                let right = r.word()?;
                if feature != u32::MAX
                    && (feature as usize >= dim
                        || left <= i
                        || right <= i
                        || left >= n
                        || right >= n)
                {
                    return Err(());
                }
                tree.push(Node {
                    feature,
                    value,
                    left,
                    right,
                });
            }
            trees.push(tree);
        }
        if !r.0.is_empty() {
            return Err(());
        }
        Ok(Self { base, trees })
    }

    pub fn predict(&self, row: &[f32]) -> f32 {
        let mut logit = self.base as f64;
        for tree in &self.trees {
            let mut node = &tree[0];
            while node.feature != u32::MAX {
                let next = if row[node.feature as usize] <= node.value {
                    node.left
                } else {
                    node.right
                };
                node = &tree[next as usize];
            }
            logit += node.value as f64;
        }
        logit as f32
    }
}
