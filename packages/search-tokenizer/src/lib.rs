#![cfg_attr(all(feature = "extension-runtime", not(test)), no_std)]
extern crate alloc;
#[cfg(all(feature = "extension-runtime", not(test)))]
mod runtime;
use alloc::{
    string::{String, ToString},
    vec,
    vec::Vec,
};
mod note;
mod record;
mod unicode;
use core::{ffi::c_void, slice, str};
pub use note::note_text;
pub use record::{creator_name, year};
pub use unicode::fold;
use unicode::{Span, compose, decompose, folds_to_word, is_mark, letter};

pub const VERSION: u32 = 2;

const TAGS: &[&str] = &[
    "<i>",
    "</i>",
    "<b>",
    "</b>",
    "<sub>",
    "</sub>",
    "<sup>",
    "</sup>",
    "<span style=\"font-variant:small-caps;\">",
    "<span class=\"nocase\">",
    "</span>",
];

#[derive(Clone, Copy, PartialEq)]
enum Class {
    Gap,
    Word,
    Char,
    Symbol,
}

const UNSPACED: &[(u32, u32)] = &[
    (0xE01, 0xE3A),
    (0xE40, 0xE4E),
    (0xE50, 0xE59),
    (0xE81, 0xE82),
    (0xE84, 0xE84),
    (0xE86, 0xE8A),
    (0xE8C, 0xEA3),
    (0xEA5, 0xEA5),
    (0xEA7, 0xEBD),
    (0xEC0, 0xEC4),
    (0xEC6, 0xEC6),
    (0xEC8, 0xECE),
    (0xED0, 0xED9),
    (0xEDC, 0xEDF),
    (0x1000, 0x1049),
    (0x1050, 0x109D),
    (0x1100, 0x11FF),
    (0x1780, 0x17D3),
    (0x17D7, 0x17D7),
    (0x17DC, 0x17DD),
    (0x17E0, 0x17E9),
    (0x17F0, 0x17F9),
    (0x3005, 0x3005),
    (0x3007, 0x3007),
    (0x3021, 0x3029),
    (0x302E, 0x302F),
    (0x3038, 0x303B),
    (0x3041, 0x3096),
    (0x3099, 0x309A),
    (0x309D, 0x309F),
    (0x30A1, 0x30FA),
    (0x30FC, 0x30FF),
    (0x3131, 0x318E),
    (0x31F0, 0x31FF),
    (0x3400, 0x4DBF),
    (0x4E00, 0x9FFF),
    (0xA960, 0xA97C),
    (0xA9E0, 0xA9FE),
    (0xAA60, 0xAA76),
    (0xAA7A, 0xAA7F),
    (0xAC00, 0xD7A3),
    (0xD7B0, 0xD7C6),
    (0xD7CB, 0xD7FB),
    (0xF900, 0xFA6D),
    (0xFA70, 0xFAD9),
    (0xFF66, 0xFFBE),
    (0xFFC2, 0xFFC7),
    (0xFFCA, 0xFFCF),
    (0xFFD2, 0xFFD7),
    (0xFFDA, 0xFFDC),
    (0x116D0, 0x116E3),
    (0x16FE3, 0x16FE3),
    (0x16FF0, 0x16FF6),
    (0x1AFF0, 0x1AFF3),
    (0x1AFF5, 0x1AFFB),
    (0x1AFFD, 0x1AFFE),
    (0x1B000, 0x1B128),
    (0x1B132, 0x1B132),
    (0x1B150, 0x1B152),
    (0x1B155, 0x1B155),
    (0x1B164, 0x1B168),
    (0x20000, 0x2A6DF),
    (0x2A700, 0x2B81E),
    (0x2B820, 0x2CEAD),
    (0x2CEB0, 0x2EBE0),
    (0x2EBF0, 0x2EE5D),
    (0x2F800, 0x2FA1D),
    (0x30000, 0x3134A),
    (0x31350, 0x33479),
];

fn unspaced(c: char) -> bool {
    let at = UNSPACED.partition_point(|&(_, last)| last < u32::from(c));
    UNSPACED
        .get(at)
        .is_some_and(|&(first, _)| first <= u32::from(c))
}

fn class(c: char) -> Class {
    if c.is_ascii() {
        return if c.is_ascii_alphanumeric() {
            Class::Word
        } else {
            Class::Gap
        };
    }
    if unspaced(c) {
        Class::Char
    } else if letter(c).is_some_and(|to| !to.chars().any(char::is_alphanumeric)) {
        Class::Gap
    } else if c.is_alphanumeric() || is_mark(c) {
        Class::Word
    } else if folds_to_word(c) {
        Class::Symbol
    } else {
        Class::Gap
    }
}

fn joins(c: char) -> bool {
    matches!(fold(c.encode_utf8(&mut [0; 4])).as_str(), "'" | "-" | "")
}

type Token = (String, usize, usize, Class);

fn characters(text: &str) -> impl Iterator<Item = Span> {
    let mut at = 0;
    core::iter::from_fn(move || {
        loop {
            let c = text[at..].chars().next()?;
            if c == '<' {
                if let Some(tag) = TAGS.iter().find(|tag| text[at..].starts_with(*tag)) {
                    at += tag.len();
                    continue;
                }
            }
            let start = at;
            at += c.len_utf8();
            return Some((c, start, at));
        }
    })
}

fn fold_spans(chars: impl Iterator<Item = Span>) -> Vec<Span> {
    compose(
        decompose(chars)
            .into_iter()
            .flat_map(|(c, s, e)| c.to_lowercase().map(move |l| (l, s, e))),
    )
}

fn fold_run(kind: Class, chars: &[Span], out: &mut Vec<Token>) {
    let (Some(&(_, start, _)), Some(&(_, _, end))) = (chars.first(), chars.last()) else {
        return;
    };
    let folded = if kind != Class::Char {
        let word: String = chars.iter().map(|&(c, _, _)| c).collect();
        if word.is_ascii() {
            out.push((word.to_ascii_lowercase(), start, end, Class::Word));
            return;
        }
        let decomposed: String = decompose(word.chars().map(|c| (c, start, end)))
            .into_iter()
            .map(|(c, _, _)| c)
            .collect();
        compose(decomposed.to_lowercase().chars().map(|c| (c, start, end)))
    } else {
        fold_spans(chars.iter().copied())
    };
    let mut term = String::new();
    let mut span = (usize::MAX, 0);
    for (c, s, e) in folded {
        let k = class(c);
        if k != Class::Word && !term.is_empty() {
            out.push((core::mem::take(&mut term), span.0, span.1, Class::Word));
            span = (usize::MAX, 0);
        }
        match k {
            Class::Word => {
                term.push(c);
                span = (span.0.min(s), span.1.max(e));
            }
            Class::Char => out.push((c.to_string(), s, e, Class::Char)),
            Class::Gap | Class::Symbol => {}
        }
    }
    if !term.is_empty() {
        out.push((term, span.0, span.1, Class::Word));
    }
}

struct Chain<'a> {
    parts: Vec<(String, usize, usize)>,
    joined: bool,
    emit: &'a mut dyn FnMut(&str, usize, usize, bool) -> Result<(), i32>,
}

impl Chain<'_> {
    fn flush(&mut self) -> Result<(), i32> {
        let parts = core::mem::take(&mut self.parts);
        let last = parts.len().saturating_sub(1);
        for (i, (term, start, end)) in parts.iter().enumerate() {
            (self.emit)(term, *start, *end, false)?;
            if !self.joined || last == 0 {
                continue;
            }
            let whole = (last > 1).then_some((0, last));
            let forms = [
                (i > 0).then(|| (i - 1, i)),
                whole.filter(|_| i == last),
                whole.filter(|_| i == 0),
                (i < last).then_some((i, i + 1)),
            ];
            for (from, upto) in forms.into_iter().flatten() {
                let joined: String = parts[from..=upto]
                    .iter()
                    .map(|(t, _, _)| t.as_str())
                    .collect();
                (self.emit)(&joined, parts[from].1, parts[upto].2, true)?;
            }
        }
        Ok(())
    }

    fn push(&mut self, token: Token, linked: bool) -> Result<(), i32> {
        let (term, start, end, kind) = token;
        if !linked {
            self.flush()?;
        }
        if kind == Class::Char {
            return (self.emit)(&term, start, end, false);
        }
        self.parts.push((term, start, end));
        Ok(())
    }
}

fn letters(term: &str) -> bool {
    term.chars().all(char::is_alphabetic)
}

fn tokenize_str(
    text: &str,
    joined: bool,
    emit: &mut dyn FnMut(&str, usize, usize, bool) -> Result<(), i32>,
) -> Result<(), i32> {
    let mut chain = Chain {
        parts: Vec::new(),
        joined,
        emit,
    };
    let mut run: Vec<Span> = Vec::new();
    let mut run_class = Class::Gap;
    let mut gap: Vec<char> = Vec::new();
    let mut tokens: Vec<Token> = Vec::new();
    let mut previous = Class::Gap;
    let mut close =
        |kind: Class, run: &[Span], gap: &mut Vec<char>, chain: &mut Chain| -> Result<(), i32> {
            fold_run(kind, run, &mut tokens);
            let joiner = matches!(gap[..], [c] if joins(c));
            let adjacent = gap.is_empty() && (kind == Class::Symbol || previous == Class::Symbol);
            gap.clear();
            previous = kind;
            for (index, token) in tokens.drain(..).enumerate() {
                let linked = index == 0
                    && token.3 == Class::Word
                    && chain.parts.last().is_some_and(|(term, _, _)| {
                        adjacent || (joiner && letters(term) && letters(&token.0))
                    });
                chain.push(token, linked)?;
            }
            Ok(())
        };
    for (c, start, end) in characters(text) {
        let k = class(c);
        if k != run_class || k == Class::Symbol {
            if run_class != Class::Gap {
                close(run_class, &run, &mut gap, &mut chain)?;
            }
            run.clear();
            run_class = k;
        }
        if k == Class::Gap {
            gap.push(c);
        } else {
            run.push((c, start, end));
        }
    }
    if run_class != Class::Gap {
        close(run_class, &run, &mut gap, &mut chain)?;
    }
    chain.flush()
}

pub fn tokenize(
    text: &[u8],
    joined: bool,
    mut emit: impl FnMut(&str, usize, usize, bool) -> Result<(), i32>,
) -> Result<(), i32> {
    let mut at = 0;
    for chunk in text.utf8_chunks() {
        tokenize_str(chunk.valid(), joined, &mut |term, start, end, colocated| {
            emit(term, at + start, at + end, colocated)
        })?;
        at += chunk.valid().len() + chunk.invalid().len();
    }
    Ok(())
}

const MAX_END_CODE_POINTS: usize = 64;

fn ends(term: &str, min_end_code_points: usize) -> impl Iterator<Item = &str> {
    let count = term.chars().count().saturating_sub(min_end_code_points);
    term.char_indices()
        .skip(1)
        .take(count)
        .map(|(at, _)| &term[at..])
}

fn first_code_points(term: &str, count: usize) -> &str {
    term.char_indices()
        .nth(count)
        .map_or(term, |(at, _)| &term[..at])
}

pub fn tokenize_with_ends(
    text: &[u8],
    min_end_code_points: usize,
    mut emit: impl FnMut(&str, usize, usize, bool) -> Result<(), i32>,
) -> Result<(), i32> {
    tokenize(text, true, |term, start, end, colocated| {
        emit(term, start, end, colocated)?;
        for part in ends(term, min_end_code_points) {
            emit(
                first_code_points(part, MAX_END_CODE_POINTS),
                start,
                end,
                true,
            )?;
        }
        Ok(())
    })
}

/// Cuts each token as `tokenize_with_ends` cuts an end, or a longer prefix finds no end. So a longer typed text also finds a word that holds only its first `MAX_END_CODE_POINTS`.
pub fn tokenize_prefix(
    text: &[u8],
    mut emit: impl FnMut(&str, usize, usize, bool) -> Result<(), i32>,
) -> Result<(), i32> {
    tokenize(text, false, |term, start, end, colocated| {
        emit(
            first_code_points(term, MAX_END_CODE_POINTS),
            start,
            end,
            colocated,
        )
    })
}

pub fn fold_bytes(text: &[u8]) -> String {
    let mut folded = String::with_capacity(text.len());
    for chunk in text.utf8_chunks() {
        folded.push_str(&fold(chunk.valid()));
        if !chunk.invalid().is_empty() {
            folded.push(' ');
        }
    }
    folded
}

fn utf16_offsets(text: &[u8], positions: &[usize]) -> Vec<usize> {
    let mut offsets = Vec::with_capacity(positions.len());
    let mut pending = positions.iter().copied().peekable();
    let (mut at, mut units) = (0, 0);
    let mut advance = |at: usize, units: usize, offsets: &mut Vec<usize>| {
        while pending.next_if(|&position| position <= at).is_some() {
            offsets.push(units);
        }
    };
    for chunk in text.utf8_chunks() {
        for c in chunk.valid().chars() {
            advance(at, units, &mut offsets);
            at += c.len_utf8();
            units += c.len_utf16();
        }
        if !chunk.invalid().is_empty() {
            advance(at, units, &mut offsets);
            at += chunk.invalid().len();
            units += 1;
        }
    }
    advance(usize::MAX, units, &mut offsets);
    offsets
}

fn ranges_inside(
    text: &[u8],
    (term, start, end): &(String, usize, usize),
    typed: &str,
    min_end_code_points: usize,
) -> Vec<(usize, usize)> {
    let found: Vec<usize> = (1..)
        .zip(ends(term, min_end_code_points))
        .filter(|(_, part)| part.starts_with(typed))
        .map(|(at, _)| at)
        .collect();
    if found.is_empty() {
        return vec![];
    }
    let source = str::from_utf8(&text[*start..*end]).unwrap_or_default();
    let letters: Vec<Span> =
        fold_spans(characters(source).filter(|&(c, _, _)| class(c) != Class::Gap))
            .into_iter()
            .filter(|&(c, _, _)| class(c) == Class::Word)
            .collect();
    if letters.len() != term.chars().count() {
        return vec![(*start, *end)];
    }
    let count = typed.chars().count();
    found
        .into_iter()
        .map(|at| {
            let last = letters[at + count - 1].2;
            let marks: usize = source[last..]
                .chars()
                .take_while(|&c| is_mark(c))
                .map(char::len_utf8)
                .sum();
            (start + letters[at].1, start + last + marks)
        })
        .collect()
}

/// UTF-16 ranges. A typed word marks the whole of each token that it starts. With `min_end_code_points`, a typed word that is one token also marks its own letters where a `detail=none` index with these ends finds them inside a token.
pub fn highlight(
    title: &[u8],
    words: &[u8],
    min_end_code_points: Option<usize>,
) -> Vec<(usize, usize)> {
    let mut positions: Vec<Vec<(String, usize, usize)>> = vec![];
    let _ = tokenize(title, true, |t, s, e, colocated| {
        match positions.last_mut() {
            Some(alternatives) if colocated => alternatives.push((t.to_string(), s, e)),
            _ => positions.push(vec![(t.to_string(), s, e)]),
        }
        Ok(())
    });
    let mut ranges = vec![];
    for word in String::from_utf8_lossy(words).split_whitespace() {
        let mut q: Vec<String> = vec![];
        let _ = tokenize(word.as_bytes(), false, |t, _, _, _| {
            q.push(t.to_string());
            Ok(())
        });
        let Some(last) = q.len().checked_sub(1) else {
            continue;
        };
        if let (0, Some(min_end_code_points)) = (last, min_end_code_points) {
            q[0] = first_code_points(&q[0], MAX_END_CODE_POINTS).to_string();
            for token in positions.iter().flatten() {
                ranges.extend(ranges_inside(title, token, &q[0], min_end_code_points));
            }
        }
        let prefix_end = |at: usize| {
            let mut length = 0;
            positions[at..]
                .iter()
                .map(|alternatives| &alternatives[0])
                .find(|(part, _, _)| {
                    length += part.len();
                    length >= q[last].len()
                })
                .map(|&(_, _, end)| end)
        };
        for i in 0..positions.len().saturating_sub(last) {
            let inner = (0..last).all(|j| positions[i + j].iter().any(|(t, _, _)| *t == q[j]));
            let own = positions[i + last][0].1;
            let prefix = positions[i + last]
                .iter()
                .any(|(t, s, _)| *s == own && t.starts_with(&q[last]));
            let start = positions[i]
                .iter()
                .filter(|(t, _, _)| last > 0 && *t == q[0])
                .map(|&(_, s, _)| s)
                .min()
                .unwrap_or(positions[i][0].1);
            if let (true, true, Some(end)) = (inner, prefix, prefix_end(i + last)) {
                ranges.push((start, end));
            }
        }
    }
    ranges.sort_unstable();
    let mut merged: Vec<(usize, usize)> = vec![];
    for (s, e) in ranges {
        match merged.last_mut() {
            Some(m) if s <= m.1 => m.1 = m.1.max(e),
            _ => merged.push((s, e)),
        }
    }
    let positions: Vec<usize> = merged.iter().flat_map(|&(s, e)| [s, e]).collect();
    let offsets = utf16_offsets(title, &positions);
    offsets
        .chunks_exact(2)
        .map(|pair| (pair[0], pair[1]))
        .collect()
}

pub fn distance(a: &str, b: &str, cap: usize) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.len().abs_diff(b.len()) > cap {
        return cap.saturating_add(1);
    }
    let mut before: Vec<usize> = vec![0; b.len() + 1];
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    let mut current: Vec<usize> = vec![0; b.len() + 1];
    for i in 1..=a.len() {
        current[0] = i;
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut v = (previous[j] + 1)
                .min(current[j - 1] + 1)
                .min(previous[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                v = v.min(before[j - 2] + 1);
            }
            current[j] = v;
        }
        core::mem::swap(&mut before, &mut previous);
        core::mem::swap(&mut previous, &mut current);
    }
    previous[b.len()]
}

unsafe fn input<'a>(ptr: *const u8, len: i32) -> &'a [u8] {
    if len <= 0 || ptr.is_null() {
        return &[];
    }
    unsafe { slice::from_raw_parts(ptr, len as usize) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_highlight(
    title: *const u8,
    tlen: i32,
    words: *const u8,
    wlen: i32,
    min_end_code_points: i32,
    ctx: *mut c_void,
    emit: extern "C" fn(*mut c_void, i32, i32),
) {
    let (title, words) = unsafe { (input(title, tlen), input(words, wlen)) };
    let min_end_code_points = usize::try_from(min_end_code_points)
        .ok()
        .filter(|&count| count > 0);
    for (start, end) in highlight(title, words, min_end_code_points) {
        emit(ctx, start as i32, end as i32);
    }
}

type Callback = extern "C" fn(*mut c_void, *const u8, i32, i32, i32, i32) -> i32;

fn calling(
    ctx: *mut c_void,
    cb: Callback,
) -> impl FnMut(&str, usize, usize, bool) -> Result<(), i32> {
    move |term, start, end, colocated| match cb(
        ctx,
        term.as_ptr(),
        term.len() as i32,
        start as i32,
        end as i32,
        i32::from(colocated),
    ) {
        0 => Ok(()),
        rc => Err(rc),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_tokenize(
    ctx: *mut c_void,
    ptr: *const u8,
    len: i32,
    joined: i32,
    cb: Callback,
) -> i32 {
    tokenize(unsafe { input(ptr, len) }, joined != 0, calling(ctx, cb))
        .err()
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_tokenize_with_ends(
    ctx: *mut c_void,
    ptr: *const u8,
    len: i32,
    min_end_code_points: i32,
    cb: Callback,
) -> i32 {
    let min_end_code_points = usize::try_from(min_end_code_points).unwrap_or(0);
    tokenize_with_ends(
        unsafe { input(ptr, len) },
        min_end_code_points,
        calling(ctx, cb),
    )
    .err()
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_tokenize_prefix(
    ctx: *mut c_void,
    ptr: *const u8,
    len: i32,
    cb: Callback,
) -> i32 {
    tokenize_prefix(unsafe { input(ptr, len) }, calling(ctx, cb))
        .err()
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_distance(
    a: *const u8,
    alen: i32,
    b: *const u8,
    blen: i32,
    cap: i32,
) -> i32 {
    let cap = usize::try_from(cap).unwrap_or(usize::MAX);
    match unsafe {
        (
            str::from_utf8(input(a, alen)),
            str::from_utf8(input(b, blen)),
        )
    } {
        (Ok(a), Ok(b)) => i32::try_from(distance(a, b, cap)).unwrap_or(i32::MAX),
        _ => i32::MAX,
    }
}

type Output = extern "C" fn(*mut c_void, *const u8, i32);

fn emit(ctx: *mut c_void, out: Output, text: &str) {
    out(ctx, text.as_ptr(), text.len() as i32);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_fold(ptr: *const u8, len: i32, ctx: *mut c_void, out: Output) {
    emit(ctx, out, &fold_bytes(unsafe { input(ptr, len) }));
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_note_text(ptr: *const u8, len: i32, ctx: *mut c_void, out: Output) {
    emit(ctx, out, &note_text(unsafe { input(ptr, len) }));
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_year(ptr: *const u8, len: i32, ctx: *mut c_void, out: Output) {
    emit(ctx, out, &year(unsafe { input(ptr, len) }));
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zot_name(
    fields: *const *const u8,
    lens: *const i32,
    single: i32,
    ctx: *mut c_void,
    out: Output,
) {
    let [first, last, language] = core::array::from_fn(|i| {
        String::from_utf8_lossy(unsafe { input(*fields.add(i), *lens.add(i)) })
    });
    emit(
        ctx,
        out,
        &creator_name(&first, &last, single == 1, &language),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    fn highlight(title: &[u8], words: &[u8]) -> Vec<(usize, usize)> {
        super::highlight(title, words, None)
    }
    fn terms(t: &str) -> Vec<String> {
        let mut v = vec![];
        tokenize(t.as_bytes(), false, |s, _, _, _| {
            v.push(s.to_string());
            Ok(())
        })
        .unwrap();
        v
    }
    #[test]
    fn folds_bytes_with_invalid_utf8_as_a_separator_as_the_tokenizer_splits() {
        assert_eq!(fold_bytes("Müller2019".as_bytes()), "muller2019");
        assert_eq!(fold_bytes(b"Kahneman\xffTversky"), "kahneman tversky");
        let mut split = vec![];
        tokenize(b"Kahneman\xffTversky", false, |s, _, _, _| {
            split.push(s.to_string());
            Ok(())
        })
        .unwrap();
        assert_eq!(
            split,
            fold_bytes(b"Kahneman\xffTversky")
                .split(' ')
                .collect::<Vec<_>>()
        );
    }
    #[test]
    fn rules() {
        assert_eq!(
            terms("Lévi-Strauss, O'Brien Łódź"),
            ["levi", "strauss", "o", "brien", "lodz"]
        );
        assert_eq!(
            terms("東京大学の研究"),
            ["東", "京", "大", "学", "の", "研", "究"]
        );
        assert_eq!(terms("COVID-19疫情"), ["covid", "19", "疫", "情"]);
        assert_eq!(terms("がくもん"), ["が", "く", "も", "ん"]);
        assert_eq!(distance("tverksy", "tversky", usize::MAX), 1);
        assert_eq!(distance("kahnemann", "kahneman", usize::MAX), 1);
        assert_eq!(
            highlight("東京大学の歴史".as_bytes(), "京大".as_bytes()),
            [(1, 3)]
        );
        assert_eq!(
            highlight("Networks of Power".as_bytes(), "network pow".as_bytes()),
            [(0, 8), (12, 17)]
        );
        assert_eq!(
            highlight(
                "COVID-19 and the labour market".as_bytes(),
                "covid-19".as_bytes()
            ),
            [(0, 8)]
        );
        assert_eq!(
            highlight("Łódź industry".as_bytes(), "lodz".as_bytes()),
            [(0, 4)]
        );
    }

    #[test]
    fn invalid_utf8_is_a_gap_with_byte_offsets() {
        let title = b"M\xc3\xbcller\xed\xa0\xbd\xe6\x9d\xb1\xe4\xba\xac study";
        let mut tokens = vec![];
        tokenize(title, false, |t, s, e, _| {
            tokens.push((t.to_string(), s, e));
            Ok(())
        })
        .unwrap();
        assert_eq!(
            tokens,
            [
                ("muller".to_string(), 0, 7),
                ("東".to_string(), 10, 13),
                ("京".to_string(), 13, 16),
                ("study".to_string(), 17, 22)
            ]
        );
        assert_eq!(
            highlight(title, b"\xe4\xba\xac study"),
            [(10, 11), (12, 17)]
        );
    }

    fn spans(t: &str) -> Vec<(String, usize, usize)> {
        let mut v = vec![];
        tokenize(t.as_bytes(), false, |s, a, b, _| {
            v.push((s.to_string(), a, b));
            Ok(())
        })
        .unwrap();
        v
    }

    #[test]
    fn every_term_tokenizes_to_itself() {
        for c in (0..=0x10ffff).filter_map(char::from_u32) {
            for term in terms(&c.to_string()) {
                assert_eq!(terms(&term), [term.clone()], "{c:?}");
            }
        }
    }

    #[test]
    fn zotero_folding() {
        assert_eq!(terms("Straße"), ["strasse"]);
        assert_eq!(terms("Strasse"), ["strasse"]);
        assert_eq!(terms("Œuvre œuvre"), ["oeuvre", "oeuvre"]);
        assert_eq!(terms("Sørensen"), ["sorensen"]);
        assert_eq!(terms("ﬁnance"), ["finance"]);
        assert_eq!(terms("ｃｏｖｉｄ"), ["covid"]);
        assert_eq!(terms("йод"), terms("иод"));
        assert_eq!(terms("Ħal Saflieni"), ["hal", "saflieni"]);
        assert_eq!(terms("½"), ["1", "2"]);
        assert_eq!(terms("x²"), ["x2"]);
        assert_eq!(terms("children’s"), terms("children's"));
        assert_eq!(terms("1990–2000"), terms("1990-2000"));
        assert_eq!(terms("“quoted” ‘text’ 5′ 6″"), ["quoted", "text", "5", "6"]);
        assert_eq!(spans("Straße"), [("strasse".to_string(), 0, 7)]);
        assert_eq!(highlight("Die Straße".as_bytes(), b"strasse"), [(4, 10)]);
        assert_eq!(highlight("Œuvre".as_bytes(), b"oeuv"), [(0, 5)]);
        assert_eq!(highlight("ﬁnance".as_bytes(), b"finance"), [(0, 6)]);
        assert_eq!(highlight("ｃｏｖｉｄ study".as_bytes(), b"covid"), [(0, 5)]);
    }

    #[test]
    fn kana_voicing_and_unspaced_characters() {
        assert_ne!(terms("ガラス"), terms("カラス"));
        assert_ne!(terms("が"), terms("か"));
        assert_eq!(terms("ｶﾞﾗｽ"), terms("ガラス"));
        assert_eq!(terms("ｶﾞﾗｽ"), ["ガ", "ラ", "ス"]);
        assert_eq!(
            spans("ｶﾞﾗｽ"),
            [
                ("ガ".to_string(), 0, 6),
                ("ラ".to_string(), 6, 9),
                ("ス".to_string(), 9, 12)
            ]
        );
        assert_eq!(terms("か\u{3099}"), ["が"]);
        assert_eq!(terms("한국어"), ["한", "국", "어"]);
        assert_eq!(terms("\u{f9e1}明"), ["李", "明"]);
        let voiced = "ｶﾞ".repeat(13);
        assert_eq!(terms(&voiced), ["ガ"; 13]);
        let compatibility: String = (0xf900..0xf90d).filter_map(char::from_u32).collect();
        let unified = terms(&compatibility);
        assert_eq!(unified.len(), 13);
        assert!(unified.iter().all(|t| t.chars().count() == 1
            && !t.chars().any(|c| (0xf900..=0xfaff).contains(&(c as u32)))));
    }

    #[test]
    fn offsets_never_decrease() {
        for text in [
            "\u{1000}\u{103a}\u{1037}",
            "ก\u{e48}\u{e38}",
            "a\u{301}\u{316}b",
        ] {
            let found = spans(text);
            assert!(
                found.windows(2).all(|w| w[0].1 <= w[1].1),
                "{text:?} {found:?}"
            );
        }
    }

    #[test]
    fn formatting_tags_give_no_token() {
        let tags = [
            "<i>",
            "</i>",
            "<b>",
            "</b>",
            "<sub>",
            "</sub>",
            "<sup>",
            "</sup>",
            "<span style=\"font-variant:small-caps;\">",
            "<span class=\"nocase\">",
            "</span>",
        ];
        assert_eq!(TAGS, tags);
        for tag in tags {
            assert_eq!(terms(&format!("x{tag}y")), ["xy"], "{tag}");
            assert_eq!(terms(&format!("a {tag}b")), ["a", "b"], "{tag}");
        }
        assert_eq!(
            spans("The <i>Drosophila</i> genome"),
            [
                ("the".to_string(), 0, 3),
                ("drosophila".to_string(), 7, 17),
                ("genome".to_string(), 22, 28)
            ]
        );
        assert_eq!(spans("H<sub>2</sub>O"), [("h2o".to_string(), 0, 14)]);
        assert_eq!(
            terms("<I>x</I> <span>y</span>"),
            ["i", "x", "i", "span", "y"]
        );
        assert_eq!(terms("東<i>京</i>"), ["東", "京"]);
        assert_eq!(
            highlight("The <i>Drosophila</i> genome".as_bytes(), b"drosophila"),
            [(7, 17)]
        );
    }

    #[test]
    fn unspaced_characters_are_the_letters_marks_and_numbers_of_eight_scripts() {
        use icu_properties::{
            CodePointMapData,
            props::{GeneralCategory, GeneralCategoryGroup, Script},
        };
        let scripts = CodePointMapData::<Script>::new();
        let categories = CodePointMapData::<GeneralCategory>::new();
        let eight = [
            Script::Han,
            Script::Hiragana,
            Script::Katakana,
            Script::Hangul,
            Script::Thai,
            Script::Lao,
            Script::Khmer,
            Script::Myanmar,
        ];
        let kana_marks = ['\u{3099}', '\u{309a}', 'ー', 'ｰ', '\u{ff9e}', '\u{ff9f}'];
        for c in (0..=0x10ffff).filter_map(char::from_u32) {
            let category = categories.get(c);
            let word = [
                GeneralCategoryGroup::Letter,
                GeneralCategoryGroup::Mark,
                GeneralCategoryGroup::Number,
            ]
            .iter()
            .any(|group| group.contains(category));
            let expected = word && (eight.contains(&scripts.get(c)) || kana_marks.contains(&c));
            assert_eq!(unspaced(c), expected, "{c:?}");
        }
    }

    #[test]
    fn punctuation_between_unspaced_characters_is_a_gap() {
        assert_eq!(terms("ピア・サポート"), terms("ピアサポート"));
        assert_eq!(terms("ภาษา๏ไทย"), terms("ภาษาไทย"));
        assert_eq!(terms("二〇〇八年"), ["二", "〇", "〇", "八", "年"]);
        assert_eq!(terms("ᄀힰ"), ["ᄀ", "ힰ"]);
    }

    #[test]
    fn joined_names_are_found_without_their_apostrophe_or_hyphen() {
        assert_eq!(highlight("O'Brien".as_bytes(), b"obrien"), [(0, 7)]);
        assert_eq!(
            highlight("Lévi-Strauss".as_bytes(), b"levistrauss"),
            [(0, 12)]
        );
        assert_eq!(highlight("Lévi-Strauss".as_bytes(), b"levi"), [(0, 4)]);
        assert_eq!(highlight("Lévi-Strauss".as_bytes(), b"strauss"), [(5, 12)]);
    }

    fn indexed(t: &str) -> Vec<(String, usize, usize, bool)> {
        let mut v = vec![];
        tokenize(t.as_bytes(), true, |s, a, b, colocated| {
            v.push((s.to_string(), a, b, colocated));
            Ok(())
        })
        .unwrap();
        v
    }

    #[test]
    fn the_index_joins_letter_runs_across_one_apostrophe_dash_or_soft_hyphen() {
        assert_eq!(terms("O'Brien"), ["o", "brien"]);
        for unjoined in [
            "COVID-19",
            "COVID–19",
            "O''Brien",
            "O″Brien",
            "O - Brien",
            "1990-2000",
            "東京-大学",
            "Smith“Jones",
            "Smith”Jones",
            "Smith„Jones",
            "Smith‟Jones",
            "Smith\"Jones",
            "Smith«Jones",
            "Smith´Jones",
        ] {
            assert!(indexed(unjoined).iter().all(|t| !t.3), "{unjoined}");
        }
        for mark in [
            "'", "’", "‘", "‛", "‚", "′", "`", "ʼ", "＇", "-", "‐", "‑", "‒", "–", "—", "―", "−",
            "⁃", "⸺", "⸻", "־", "﹘", "﹣", "－", "\u{ad}",
        ] {
            let text = format!("self{mark}report");
            let whole = ("selfreport".to_string(), 0, text.len(), true);
            assert!(indexed(&text).contains(&whole), "{text:?}");
            assert_eq!(terms(&text), ["self", "report"], "{text:?}");
        }
        assert_eq!(terms("donʼt"), ["don", "t"]);
        assert_eq!(
            highlight("Smith–Jones".as_bytes(), b"smithjones"),
            [(0, 11)]
        );
        assert_eq!(
            highlight("inter\u{ad}national".as_bytes(), b"international"),
            [(0, 14)]
        );
        assert_eq!(indexed("Ｏ＇Ｂｒｉｅｎ")[1].0, "obrien");
        assert_eq!(
            highlight("Jean-Paul-Sartre".as_bytes(), b"paulsar"),
            [(5, 16)]
        );
        assert_eq!(
            highlight("Jean-Paul-Sartre".as_bytes(), b"jeanpaul"),
            [(0, 9)]
        );
        assert_eq!(
            highlight("Jean-Paul-Sartre".as_bytes(), b"jeanpauls"),
            [(0, 16)]
        );
    }

    #[test]
    fn the_index_writes_each_joined_form_at_its_first_and_its_last_part() {
        let token = |t: &str, a, b, colocated| (t.to_string(), a, b, colocated);
        assert_eq!(
            indexed("10㎎"),
            [
                token("10", 0, 2, false),
                token("10mg", 0, 5, true),
                token("mg", 2, 5, false),
                token("10mg", 0, 5, true)
            ]
        );
        assert_eq!(
            indexed("O'Brien"),
            [
                token("o", 0, 1, false),
                token("obrien", 0, 7, true),
                token("brien", 2, 7, false),
                token("obrien", 0, 7, true)
            ]
        );
        assert_eq!(
            indexed("Jean‑Paul-Sartre’s"),
            [
                token("jean", 0, 4, false),
                token("jeanpaulsartres", 0, 22, true),
                token("jeanpaul", 0, 11, true),
                token("paul", 7, 11, false),
                token("jeanpaul", 0, 11, true),
                token("paulsartre", 7, 18, true),
                token("sartre", 12, 18, false),
                token("paulsartre", 7, 18, true),
                token("sartres", 12, 22, true),
                token("s", 21, 22, false),
                token("sartres", 12, 22, true),
                token("jeanpaulsartres", 0, 22, true)
            ]
        );
        assert_eq!(
            indexed("O'Brien's"),
            [
                token("o", 0, 1, false),
                token("obriens", 0, 9, true),
                token("obrien", 0, 7, true),
                token("brien", 2, 7, false),
                token("obrien", 0, 7, true),
                token("briens", 2, 9, true),
                token("s", 8, 9, false),
                token("briens", 2, 9, true),
                token("obriens", 0, 9, true)
            ]
        );
    }

    fn with_ends(text: &[u8], min_end_code_points: usize) -> Vec<(String, usize, usize, bool)> {
        let mut v = vec![];
        tokenize_with_ends(text, min_end_code_points, |s, a, b, colocated| {
            v.push((s.to_string(), a, b, colocated));
            Ok(())
        })
        .unwrap();
        v
    }

    #[test]
    fn a_word_gives_its_ends_in_the_folded_form_at_its_own_position() {
        let ends_of = |t: &str| {
            with_ends(t.as_bytes(), 4)
                .into_iter()
                .map(|(term, ..)| term)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            with_ends("Le Réseau".as_bytes(), 4),
            [
                ("le".to_string(), 0, 2, false),
                ("reseau".to_string(), 3, 10, false),
                ("eseau".to_string(), 3, 10, true),
                ("seau".to_string(), 3, 10, true)
            ]
        );
        assert_eq!(ends_of("Straße"), ["strasse", "trasse", "rasse", "asse"]);
        assert_eq!(ends_of("ﬁeld"), ["field", "ield"]);
        assert_eq!(
            ends_of("O'Brien"),
            [
                "o", "obrien", "brien", "rien", "brien", "rien", "obrien", "brien", "rien"
            ]
        );
        assert_eq!(
            with_ends("東京大学 ภาษา".as_bytes(), 1),
            indexed("東京大学 ภาษา")
        );
        assert_eq!(
            with_ends(b"M\xc3\xbcller\xffnets", 4),
            [
                ("muller".to_string(), 0, 7, false),
                ("uller".to_string(), 0, 7, true),
                ("ller".to_string(), 0, 7, true),
                ("nets".to_string(), 8, 12, false)
            ]
        );
    }

    #[test]
    fn each_part_of_a_long_word_starts_a_stored_end() {
        let word: String = (0..300u32)
            .filter_map(|n| char::from_u32(0x43a + n * n % 22))
            .collect();
        let stored = with_ends(word.as_bytes(), 4);
        assert_eq!(stored[0].0, word);
        assert!(stored[1..].iter().all(|t| t.0.chars().count() <= 64));
        let letters: Vec<char> = word.chars().collect();
        for length in [4, 63, 64, 65, 299] {
            for part in letters.windows(length) {
                let typed: String = part.iter().collect();
                tokenize_prefix(typed.as_bytes(), |start, _, _, _| {
                    assert!(stored.iter().any(|t| t.0.starts_with(start)), "{typed}");
                    Ok(())
                })
                .unwrap();
            }
        }
    }

    #[test]
    fn a_typed_text_marks_its_letters_inside_a_word() {
        for (text, typed, ranges) in [
            ("The address book", "ress", vec![(7, 11)]),
            ("Networks", "netw", vec![(0, 8)]),
            ("Networks", "etw", vec![(1, 4)]),
            ("Networks", "rks", vec![]),
            ("bananana", "anan", vec![(1, 7)]),
            ("a Re\u{301}seau x", "eseau", vec![(3, 9)]),
            ("decafe\u{301}s", "cafe", vec![(2, 7)]),
            ("Straßenbahn", "raße", vec![(2, 6)]),
            ("Straßenbahn", "senb", vec![(4, 8)]),
            ("ﬁeld", "ield", vec![(0, 4)]),
            ("Lévi-Strauss", "vistr", vec![(2, 8)]),
            ("O'Brien", "rien", vec![(3, 7)]),
            ("inter\u{ad}national", "erna", vec![(3, 8)]),
            ("The Dros<i>oph</i>ila", "sophi", vec![(7, 19)]),
            ("𝐚𝐝𝐝𝐫𝐞𝐬𝐬", "ress", vec![(6, 14)]),
            ("10㎎ ΠΕΡΙΟΔΟΣ", "οδος", vec![(8, 12)]),
            (
                "in address of",
                "ress of in",
                vec![(0, 2), (6, 10), (11, 13)],
            ),
            ("COVID-19", "ovid-19", vec![]),
        ] {
            assert_eq!(
                super::highlight(text.as_bytes(), typed.as_bytes(), Some(4)),
                ranges,
                "{typed} in {text}"
            );
        }
        assert_eq!(super::highlight(b"\xffaddress", b"ress", Some(4)), [(4, 8)]);
        let word: String = ('a'..='z').cycle().take(90).collect();
        for (typed, range) in [(&word[1..65], (1, 65)), (&word[..64], (0, 90))] {
            assert_eq!(
                super::highlight(word.as_bytes(), format!("{typed}0").as_bytes(), Some(4)),
                [range]
            );
        }
    }

    #[test]
    fn a_typed_word_continues_after_a_joined_form() {
        assert_eq!(
            highlight("10㎎投与の効果".as_bytes(), "10mg投与".as_bytes()),
            [(0, 5)]
        );
        assert_eq!(
            highlight("25℃の水".as_bytes(), "25cの".as_bytes()),
            [(0, 4)]
        );
        assert_eq!(
            highlight("O'Brien's theorem".as_bytes(), b"obrien's"),
            [(0, 9)]
        );
        assert_eq!(
            highlight("投与量10㎎".as_bytes(), "量10mg".as_bytes()),
            [(2, 6)]
        );
        assert_eq!(highlight("O'Brien studies".as_bytes(), b"obrien"), [(0, 7)]);
        assert_eq!(highlight("10㎎投与".as_bytes(), b"1"), [(0, 2)]);
    }

    #[test]
    fn compatibility_symbols_give_the_tokens_of_their_folding() {
        assert_eq!(terms("10㎎投与"), ["10", "mg", "投", "与"]);
        assert_eq!(indexed("10㎎")[1], ("10mg".to_string(), 0, 5, true));
        assert_eq!(highlight("10㎎投与の効果".as_bytes(), b"mg"), [(2, 3)]);
        assert_eq!(highlight("10㎎投与の効果".as_bytes(), b"10mg"), [(0, 3)]);
        assert_eq!(terms("㈱日立製作所"), ["株", "日", "立", "製", "作", "所"]);
        assert_eq!(terms("25℃"), ["25", "c"]);
        assert_eq!(highlight("25℃".as_bytes(), b"25c"), [(0, 3)]);
        assert_eq!(terms("⼈⼝ № 5 ™"), ["人", "口", "no", "5", "tm"]);
        assert_eq!(
            terms("㎡ ㎏ ℉ ℡ ㍿ ㊣"),
            ["m2", "kg", "f", "tel", "株", "式", "会", "社", "正"]
        );
    }

    #[test]
    fn a_symbol_gives_the_tokens_of_its_folding_when_it_folds_to_letters_or_numbers() {
        use icu_properties::{
            CodePointMapData, CodePointSetData,
            props::{Alphabetic, GeneralCategory, GeneralCategoryGroup},
        };
        let categories = CodePointMapData::<GeneralCategory>::new();
        let alphabetic = CodePointSetData::new::<Alphabetic>();
        let in_groups = |c: char, groups: &[GeneralCategoryGroup]| {
            groups.iter().any(|group| group.contains(categories.get(c)))
        };
        let mut symbols = 0;
        for c in (0..=0x10ffff).filter_map(char::from_u32) {
            let word = in_groups(
                c,
                &[
                    GeneralCategoryGroup::Letter,
                    GeneralCategoryGroup::Mark,
                    GeneralCategoryGroup::Number,
                ],
            );
            if unspaced(c) || word || alphabetic.contains(c) {
                continue;
            }
            let text = c.to_string();
            let folded = fold(&text);
            let letters_or_numbers = folded.chars().any(|d| {
                in_groups(
                    d,
                    &[GeneralCategoryGroup::Letter, GeneralCategoryGroup::Number],
                )
            });
            let expected = if letters_or_numbers {
                terms(&folded)
            } else {
                vec![]
            };
            assert_eq!(terms(&text), expected, "{c:?}");
            symbols += usize::from(letters_or_numbers);
        }
        assert_eq!(symbols, 842);
    }

    #[test]
    fn a_mark_that_moves_takes_the_range_of_the_marks_it_moves_across() {
        assert_eq!(
            spans("ก\u{e48}\u{e38}"),
            [
                ("ก".to_string(), 0, 3),
                ("\u{e38}".to_string(), 3, 9),
                ("\u{e48}".to_string(), 3, 9)
            ]
        );
    }

    #[test]
    fn reordering_a_long_run_of_marks_takes_about_as_long_as_reading_it_in_order() {
        let fastest = |marks: &str| {
            let word = format!("a{marks}");
            (0..5)
                .map(|_| {
                    let started = std::time::Instant::now();
                    assert_eq!(terms(&word).len(), 1);
                    started.elapsed()
                })
                .min()
                .unwrap()
        };
        let ordered: String = ["\u{5a5}"; 10_000]
            .into_iter()
            .chain(["\u{592}"; 10_000])
            .collect();
        let alternating = "\u{592}\u{5a5}".repeat(10_000);
        let (ordered, alternating) = (fastest(&ordered), fastest(&alternating));
        assert!(
            alternating < ordered * 10,
            "{alternating:?} against {ordered:?} in order"
        );
    }

    #[test]
    fn distance_stops_at_the_cap() {
        assert_eq!(distance("kahneman", "kahnemann", 1), 1);
        assert_eq!(distance("kahn", "kahneman", 2), 3);
        assert_eq!(distance("ab", "ba", 0), 1);
    }
}
