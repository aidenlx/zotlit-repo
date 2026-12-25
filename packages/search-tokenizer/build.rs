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
    println!("cargo:rerun-if-changed=src/chinese-variants.json");
    println!("cargo:rerun-if-changed=src/entities.json");
    println!("cargo:rerun-if-changed=src/unspaced.json");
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
    array(&mut out, "VARIANTS", "(char, char)", &variants());
    let mut out = BufWriter::new(
        File::create(Path::new(&env::var_os("OUT_DIR").unwrap()).join("entities.rs")).unwrap(),
    );
    array(&mut out, "ENTITIES", "(&str, char)", &entities());
    let mut out = BufWriter::new(
        File::create(Path::new(&env::var_os("OUT_DIR").unwrap()).join("unspaced.rs")).unwrap(),
    );
    array(&mut out, "UNSPACED", "(u32, u32)", &unspaced());
}

fn unspaced() -> Vec<(u32, u32)> {
    let ranges: Vec<(u32, u32)> = json_strings("src/unspaced.json")
        .chunks_exact(2)
        .map(|pair| {
            let [first, last] = [0, 1].map(|end| u32::from_str_radix(&pair[end], 16).unwrap());
            (first, last)
        })
        .collect();
    assert!(
        ranges.iter().all(|(first, last)| first <= last)
            && ranges.windows(2).all(|pair| pair[0].1 < pair[1].0),
        "src/unspaced.json: write the ranges in ascending order, with no overlap"
    );
    ranges
}

fn entities() -> Vec<(String, char)> {
    let mut entities: Vec<(String, char)> = json_strings("src/entities.json")
        .chunks_exact(2)
        .map(|pair| {
            let mut chars = pair[1].chars();
            let c = chars.next().unwrap();
            assert!(
                chars.next().is_none(),
                "src/entities.json: an entity is one character"
            );
            (pair[0].clone(), c)
        })
        .collect();
    entities.sort_unstable();
    entities
}

fn letters() -> Vec<(char, String)> {
    let mut letters: Vec<(char, String)> = json_strings("src/letters.json")
        .chunks_exact(2)
        .map(|pair| {
            let mut chars = pair[0].chars();
            let letter = chars.next().unwrap();
            assert!(
                chars.next().is_none(),
                "src/letters.json: a key is one character"
            );
            assert!(
                letter.nfkd().eq([letter])
                    && letter.to_lowercase().eq([letter])
                    && !STRIPPED.contains(&letter),
                "src/letters.json: the fold changes {letter:?} before it reads this table (NFKD, no marks, lower case), so the key never matches"
            );
            (letter, pair[1].clone())
        })
        .collect();
    letters.sort_unstable();
    assert!(
        letters.windows(2).all(|pair| pair[0].0 != pair[1].0),
        "src/letters.json: a key occurs two times"
    );
    letters
}

fn variants() -> Vec<(char, char)> {
    let mut variants: Vec<(char, char)> = json_strings("src/chinese-variants.json")
        .iter()
        .flat_map(|group| {
            let mut members = group.chars();
            let usual = members.next().unwrap();
            members.map(move |other| (other, usual)).collect::<Vec<_>>()
        })
        .collect();
    variants.sort_unstable();
    variants
}

fn json_strings(path: &str) -> Vec<String> {
    let text = std::fs::read_to_string(path).unwrap();
    let mut strings = Vec::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '"' {
            continue;
        }
        let mut string = String::new();
        loop {
            match chars.next().unwrap() {
                '"' => break,
                '\\' => match chars.next().unwrap() {
                    'u' => {
                        let hex: String = chars.by_ref().take(4).collect();
                        string
                            .push(char::from_u32(u32::from_str_radix(&hex, 16).unwrap()).unwrap());
                    }
                    escaped @ ('"' | '\\') => string.push(escaped),
                    other => panic!("{path}: write \\{other} as \\u and four hex digits"),
                },
                c => string.push(c),
            }
        }
        strings.push(string);
    }
    strings
}
