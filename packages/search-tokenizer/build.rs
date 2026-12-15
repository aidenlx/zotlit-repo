use std::{
    env,
    fmt::Debug,
    fs::File,
    io::{BufWriter, Write},
    path::Path,
};
use unicode_normalization::{
    UnicodeNormalization,
    char::{canonical_combining_class, compose, decompose_canonical, is_combining_mark},
};

fn array(out: &mut impl Write, name: &str, ty: &str, values: &[impl Debug]) {
    writeln!(out, "static {name}: &[{ty}] = &{values:?};").unwrap();
}

const STRIPPED: std::ops::RangeInclusive<char> = '\u{300}'..='\u{36f}';

fn hangul(c: char) -> bool {
    ('\u{ac00}'..='\u{d7a3}').contains(&c)
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src/letters.json");
    let mut out = BufWriter::new(
        File::create(Path::new(&env::var_os("OUT_DIR").unwrap()).join("unicode.rs")).unwrap(),
    );
    let mut properties = Vec::new();
    let mut previous = None;
    let mut entries = Vec::new();
    let mut starts = Vec::new();
    let mut table = String::new();
    let mut pairs = Vec::new();
    for c in (0..=0x10ffff).filter_map(char::from_u32) {
        let flags =
            u32::from(canonical_combining_class(c)) | (u32::from(is_combining_mark(c)) << 8);
        if previous != Some(flags) {
            properties.push((u32::from(c) << 9) | flags);
            previous = Some(flags);
        }
        if hangul(c) {
            continue;
        }
        let fold: String = c.nfkd().filter(|d| !STRIPPED.contains(d)).collect();
        if !fold.chars().eq([c]) {
            assert!(fold.len() < 64);
            if entries.len() % 32 == 0 {
                starts.push(u16::try_from(table.len()).unwrap());
            }
            entries.push((u32::from(c) << 6) | u32::try_from(fold.len()).unwrap());
            table.push_str(&fold);
        }
        let mut parts = Vec::new();
        decompose_canonical(c, |d| parts.push(d));
        if let Some((&last, rest)) = parts.split_last() {
            let first: Vec<char> = rest.iter().copied().nfc().collect();
            if let [first] = first[..] {
                if compose(first, last) == Some(c) && !parts.iter().any(|d| STRIPPED.contains(d)) {
                    pairs.push((u32::from(first), u32::from(last), u32::from(c)));
                }
            }
        }
    }
    pairs.sort_unstable();
    array(&mut out, "PROPERTIES", "u32", &properties);
    array(&mut out, "ENTRIES", "u32", &entries);
    array(&mut out, "STARTS", "u16", &starts);
    array(&mut out, "PAIRS", "(u32, u32, u32)", &pairs);
    writeln!(out, "static FOLDED: &str = {table:?};").unwrap();
    array(&mut out, "LETTERS", "(char, &str)", &letters());
}

fn letters() -> Vec<(char, String)> {
    let text = std::fs::read_to_string("src/letters.json").unwrap();
    assert!(
        !text.contains('\\'),
        "src/letters.json: write each letter and its folded text as they are, with no escape"
    );
    let strings: Vec<&str> = text.split('"').skip(1).step_by(2).collect();
    strings
        .chunks_exact(2)
        .map(|pair| {
            let mut chars = pair[0].chars();
            let letter = chars.next().unwrap();
            assert!(
                chars.next().is_none(),
                "src/letters.json: a key is one letter"
            );
            (letter, pair[1].to_string())
        })
        .collect()
}
