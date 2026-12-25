use alloc::{string::String, vec, vec::Vec};

include!(concat!(env!("OUT_DIR"), "/unicode.rs"));

fn properties(c: char) -> u32 {
    let end = PROPERTIES.partition_point(|&entry| entry >> 9 <= u32::from(c));
    PROPERTIES[end - 1] & 0x1ff
}

fn combining_class(c: char) -> u8 {
    properties(c) as u8
}

pub fn is_mark(c: char) -> bool {
    properties(c) & 0x100 != 0
}

fn folded(c: char, mut emit: impl FnMut(char)) {
    match ENTRIES.binary_search_by_key(&u32::from(c), |&entry| entry >> 6) {
        Ok(i) => {
            let block = i / 32 * 32;
            let start = usize::from(STARTS[i / 32])
                + ENTRIES[block..i]
                    .iter()
                    .map(|&entry| (entry & 63) as usize)
                    .sum::<usize>();
            FOLDED[start..start + (ENTRIES[i] & 63) as usize]
                .chars()
                .for_each(emit)
        }
        Err(_) => emit(c),
    }
}

pub fn letter(c: char) -> Option<&'static str> {
    LETTERS
        .binary_search_by_key(&c, |&(from, _)| from)
        .ok()
        .map(|i| LETTERS[i].1)
}

fn usual_form(c: char) -> char {
    VARIANTS
        .binary_search_by_key(&c, |&(from, _)| from)
        .map_or(c, |i| VARIANTS[i].1)
}

pub fn folds_to_word(c: char) -> bool {
    let mut word = false;
    folded(c, |d| word |= d.is_alphanumeric());
    word
}

fn composed(first: char, second: char) -> Option<char> {
    let (a, b) = (u32::from(first), u32::from(second));
    if (0x1100..=0x1112).contains(&a) && (0x1161..=0x1175).contains(&b) {
        return char::from_u32(0xac00 + ((a - 0x1100) * 21 + (b - 0x1161)) * 28);
    }
    if (0xac00..=0xd7a3).contains(&a) && (a - 0xac00) % 28 == 0 && (0x11a8..=0x11c2).contains(&b) {
        return char::from_u32(a + b - 0x11a7);
    }
    PAIRS
        .binary_search_by_key(&(a, b), |&(x, y, _)| (x, y))
        .ok()
        .and_then(|i| char::from_u32(PAIRS[i].2))
}

pub type Span = (char, usize, usize);

pub fn decompose(input: impl Iterator<Item = Span>) -> Vec<Span> {
    let mut result = Vec::new();
    for (c, start, end) in input {
        folded(c, |d| result.push((d, start, end)));
    }
    result
}

fn reorder(run: &mut [(u8, Span)]) {
    if run.len() < 2 {
        return;
    }
    let mut least = vec![u8::MAX; run.len() + 1];
    for i in (0..run.len()).rev() {
        least[i] = least[i + 1].min(run[i].0);
    }
    let (mut first, mut most) = (0, 0);
    for i in 0..run.len() {
        most = most.max(run[i].0);
        if most <= least[i + 1] {
            let block = &mut run[first..=i];
            if block.len() > 1 {
                let span = block
                    .iter()
                    .fold((usize::MAX, 0), |(s, e), &(_, (_, a, b))| {
                        (s.min(a), e.max(b))
                    });
                for (_, (_, s, e)) in block.iter_mut() {
                    (*s, *e) = span;
                }
                block.sort_by_key(|&(class, _)| class);
            }
            (first, most) = (i + 1, 0);
        }
    }
}

pub fn compose(input: impl Iterator<Item = Span>) -> Vec<Span> {
    let mut ordered: Vec<(u8, Span)> = Vec::new();
    for (c, start, end) in input {
        match letter(c) {
            Some(to) => ordered.extend(to.chars().map(|d| (combining_class(d), (d, start, end)))),
            None => ordered.push((combining_class(c), (usual_form(c), start, end))),
        }
    }
    for run in ordered.split_mut(|&(class, _)| class == 0) {
        reorder(run);
    }
    let mut result: Vec<Span> = Vec::with_capacity(ordered.len());
    let mut starter: Option<usize> = None;
    let mut last = 0u8;
    for (class, (c, start, end)) in ordered {
        if let Some(at) = starter {
            let adjacent = at + 1 == result.len();
            if adjacent || (last != 0 && last < class) {
                if let Some(joined) = composed(result[at].0, c) {
                    let (_, first, last_end) = result[at];
                    result[at] = (joined, first.min(start), last_end.max(end));
                    continue;
                }
            }
        }
        if class == 0 {
            starter = Some(result.len());
        }
        last = class;
        result.push((c, start, end));
    }
    result
}

pub fn fold(word: &str) -> String {
    if word.is_ascii() && !word.chars().any(|c| letter(c).is_some()) {
        return word.to_ascii_lowercase();
    }
    let decomposed: String = decompose(word.chars().map(|c| (c, 0, 0)))
        .into_iter()
        .map(|(c, _, _)| c)
        .collect();
    compose(decomposed.to_lowercase().chars().map(|c| (c, 0, 0)))
        .into_iter()
        .map(|(c, _, _)| c)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
    use icu_properties::{
        CodePointMapData,
        props::{CanonicalCombiningClass, GeneralCategory, GeneralCategoryGroup},
    };

    fn zotero(text: &str) -> String {
        let decomposed: String = DecomposingNormalizerBorrowed::new_nfkd()
            .normalize(text)
            .chars()
            .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
            .collect();
        let mapped: String = decomposed
            .to_lowercase()
            .chars()
            .map(|c| {
                LETTERS
                    .iter()
                    .find(|&&(from, _)| from == c)
                    .map_or_else(|| usual_form(c).to_string(), |&(_, to)| to.to_string())
            })
            .collect();
        ComposingNormalizerBorrowed::new_nfc()
            .normalize(&mapped)
            .into_owned()
    }

    #[test]
    fn unicode_tables_equal_icu() {
        let classes = CodePointMapData::<CanonicalCombiningClass>::new();
        let categories = CodePointMapData::<GeneralCategory>::new();
        for c in (0..=0x10ffff).filter_map(char::from_u32) {
            assert_eq!(
                is_mark(c),
                GeneralCategoryGroup::Mark.contains(categories.get(c)),
                "{c:?}"
            );
            assert_eq!(combining_class(c), classes.get(c).0, "{c:?}");
            let text = c.to_string();
            assert_eq!(fold(&text), zotero(&text), "{c:?}");
        }
    }

    #[test]
    fn folding_equals_zotero_across_characters() {
        for word in [
            "ΟΣ",
            "ŁÓDŹ",
            "A\u{5b0}\u{323}\u{316}B",
            "ก\u{e38}\u{e3a}\u{e39}",
            "한글",
            "\u{1100}\u{1161}\u{11a8}",
            "A\u{05ae}\u{093c}\u{0334}B",
            "ｶﾞﾗｽ",
            "か\u{3099}く",
            "e\u{301}\u{3099}",
            "Œuvre",
            "Sørensen",
            "Straße",
            "ﬁnance",
            "ｃｏｖｉｄ",
            "йод",
            "שָׁלוֹם",
            "\u{fb2c}",
            "\u{0928}\u{093c}",
        ] {
            assert_eq!(fold(word), zotero(word), "{word:?}");
        }
    }

    #[test]
    fn folding_is_stable() {
        for c in (0..=0x10ffff).filter_map(char::from_u32) {
            let once = fold(&c.to_string());
            assert_eq!(fold(&once), once, "{c:?}");
        }
    }

    #[test]
    fn each_letter_folds_in_both_cases() {
        for (letter, folded) in [
            ("ø", "o"),
            ("Ø", "o"),
            ("œ", "oe"),
            ("Œ", "oe"),
            ("æ", "ae"),
            ("Æ", "ae"),
            ("ł", "l"),
            ("Ł", "l"),
            ("đ", "d"),
            ("Đ", "d"),
            ("ð", "d"),
            ("Ð", "d"),
            ("þ", "th"),
            ("Þ", "th"),
            ("ß", "ss"),
            ("ẞ", "ss"),
            ("ı", "i"),
            ("⁄", "/"),
            ("ħ", "h"),
            ("Ħ", "h"),
        ] {
            assert_eq!(fold(letter), folded, "{letter:?}");
        }
        assert_eq!(LETTERS.len(), 33);
    }

    #[test]
    fn each_typographic_mark_folds_to_its_ascii_mark() {
        for (marks, folded) in [
            ("’‘‛‚′`ʼ＇", "'"),
            ("“”„‟＂\"", "\""),
            ("‐‑‒–—―−⁃⸺⸻־﹘﹣－⁻₋", "-"),
            ("\u{ad}", ""),
            ("″", "''"),
            ("´", " "),
        ] {
            for mark in marks.chars() {
                let text = format!("a{mark}b");
                assert_eq!(fold(&text), format!("a{folded}b"), "{mark:?}");
            }
        }
        for guillemet in ["«", "»", "‹", "›"] {
            assert_eq!(fold(guillemet), guillemet);
        }
    }
}
