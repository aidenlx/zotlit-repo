use alloc::string::String;

include!(concat!(env!("OUT_DIR"), "/entities.rs"));

const BLOCKS: &[&str] = &[
    "address",
    "article",
    "aside",
    "blockquote",
    "br",
    "caption",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "summary",
    "table",
    "td",
    "th",
    "tr",
    "ul",
];

const HIDDEN: &[&str] = &["script", "style"];

const WINDOWS_1252: [char; 32] = [
    '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}',
    '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
];

#[derive(Clone, Copy)]
enum Attribute {
    Before,
    Name,
    AfterName,
    BeforeValue,
    Quoted(u8),
    Unquoted,
}

fn space(b: u8) -> bool {
    matches!(b, b'\t' | b'\n' | b'\x0c' | b'\r' | b' ')
}

fn after(bytes: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    bytes[from..]
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|at| from + at + needle.len())
}

fn tag_end(bytes: &[u8], from: usize) -> Option<usize> {
    use Attribute::*;
    let mut state = Before;
    for (at, &b) in bytes.iter().enumerate().skip(from) {
        state = match (state, b) {
            (Quoted(quote), _) if b == quote => Before,
            (Quoted(_), _) => state,
            (_, b'>') => return Some(at + 1),
            (BeforeValue, b'"' | b'\'') => Quoted(b),
            (BeforeValue | AfterName, _) if space(b) => state,
            (Name | AfterName, b'=') => BeforeValue,
            (Name, _) if space(b) => AfterName,
            (Before | Name | AfterName, b'/') => Before,
            (Before | Unquoted, _) if space(b) => Before,
            (Before | AfterName, _) => Name,
            (BeforeValue, _) => Unquoted,
            (Name | Unquoted, _) => state,
        };
    }
    None
}

fn hidden_end(bytes: &[u8], mut at: usize, name: &[u8]) -> usize {
    while let Some(start) = after(bytes, at, b"</") {
        let close = start + name.len();
        if bytes
            .get(start..close)
            .is_some_and(|candidate| candidate.eq_ignore_ascii_case(name))
            && bytes
                .get(close)
                .is_some_and(|&b| space(b) || b == b'/' || b == b'>')
        {
            return start - 2;
        }
        at = start;
    }
    bytes.len()
}

fn tag(bytes: &[u8], from: usize, start: bool) -> (bool, usize) {
    let name_end = bytes[from..]
        .iter()
        .position(|&b| space(b) || b == b'/' || b == b'>')
        .map_or(bytes.len(), |at| from + at);
    let name = &bytes[from..name_end];
    let named = |names: &[&str]| {
        names
            .iter()
            .any(|known| known.as_bytes().eq_ignore_ascii_case(name))
    };
    let Some(end) = tag_end(bytes, name_end) else {
        return (false, bytes.len());
    };
    if start && named(HIDDEN) {
        return (false, hidden_end(bytes, end, name));
    }
    (named(BLOCKS), end)
}

fn comment_end(bytes: &[u8], from: usize) -> usize {
    match &bytes[from..] {
        [b'>', ..] => return from + 1,
        [b'-', b'>', ..] => return from + 2,
        _ => {}
    }
    let mut at = from;
    while let Some(dashes) = after(bytes, at, b"--") {
        match &bytes[dashes..] {
            [b'>', ..] => return dashes + 1,
            [b'!', b'>', ..] => return dashes + 2,
            _ => at = dashes - 1,
        }
    }
    bytes.len()
}

fn markup(bytes: &[u8], at: usize) -> Option<(bool, usize)> {
    let to_close = |from| after(bytes, from, b">").unwrap_or(bytes.len());
    match *bytes.get(at + 1)? {
        b'!' if bytes[at + 2..].starts_with(b"--") => Some((false, comment_end(bytes, at + 4))),
        b'!' | b'?' => Some((false, to_close(at + 2))),
        b'/' => match *bytes.get(at + 2)? {
            b'>' => Some((false, at + 3)),
            b if b.is_ascii_alphabetic() => Some(tag(bytes, at + 2, false)),
            _ => Some((false, to_close(at + 2))),
        },
        b if b.is_ascii_alphabetic() => Some(tag(bytes, at + 1, true)),
        _ => None,
    }
}

fn code_point(value: u32) -> char {
    match value {
        0 => '\u{fffd}',
        0x80..=0x9f => WINDOWS_1252[(value - 0x80) as usize],
        _ => char::from_u32(value).unwrap_or('\u{fffd}'),
    }
}

fn reference(bytes: &[u8], at: usize) -> Option<(char, usize)> {
    if bytes.get(at + 1) == Some(&b'#') {
        let (radix, from) = match bytes.get(at + 2) {
            Some(b'x' | b'X') => (16, at + 3),
            _ => (10, at + 2),
        };
        let digits = bytes[from..]
            .iter()
            .take_while(|&&b| char::from(b).is_digit(radix))
            .count();
        if digits == 0 {
            return None;
        }
        let value = bytes[from..from + digits].iter().fold(0u32, |value, &b| {
            let digit = char::from(b).to_digit(radix).unwrap_or(0);
            value.saturating_mul(radix).saturating_add(digit)
        });
        let end = from + digits;
        let end = end + usize::from(bytes.get(end) == Some(&b';'));
        return Some((code_point(value), end));
    }
    let length = bytes[at + 1..]
        .iter()
        .take_while(|b| b.is_ascii_alphanumeric())
        .count();
    let name = &bytes[at + 1..at + 1 + length];
    if length == 0 || bytes.get(at + 1 + length) != Some(&b';') {
        return None;
    }
    let found = ENTITIES
        .binary_search_by(|(known, _)| known.as_bytes().cmp(name))
        .ok()?;
    Some((ENTITIES[found].1, at + 2 + length))
}

fn line_end(text: &mut String) {
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
}

pub fn note_text(html: &[u8]) -> String {
    let html = String::from_utf8_lossy(html);
    let bytes = html.as_bytes();
    let mut text = String::with_capacity(bytes.len());
    let (mut at, mut run) = (0, 0);
    while let Some(&b) = bytes.get(at) {
        let next = match b {
            b'&' => reference(bytes, at).map(|(c, next)| {
                text.push_str(&html[run..at]);
                text.push(c);
                next
            }),
            b'<' => markup(bytes, at).map(|(boundary, next)| {
                text.push_str(&html[run..at]);
                if boundary {
                    line_end(&mut text);
                }
                next
            }),
            _ => None,
        };
        match next {
            Some(next) => (at, run) = (next, next),
            None => at += 1,
        }
    }
    text.push_str(&html[run..]);
    text
}

#[cfg(test)]
mod tests {
    use super::note_text;
    use alloc::string::String;

    fn text(html: &str) -> String {
        note_text(html.as_bytes())
    }

    #[test]
    fn a_zotero_note_gives_the_text_of_its_blocks_on_lines() {
        assert_eq!(
            text(
                "<div class=\"zotero-note znv1\"><div data-schema-version=\"9\"><h1>Reading summary</h1>\n<p>A finding is less likely to be true.</p>\n<p>For my chapter: report effect sizes.</p>\n</div></div>"
            ),
            "Reading summary\n\nA finding is less likely to be true.\n\nFor my chapter: report effect sizes.\n\n"
        );
        assert_eq!(
            text(
                "<pre class=\"math\">$$\\frac{a}{b}$$</pre><p><span class=\"math\">$x^2$</span> H<sub>2</sub>O <span style=\"color: #ff2020\">red</span></p>"
            ),
            "$$\\frac{a}{b}$$\n$x^2$ H2O red\n"
        );
    }

    #[test]
    fn an_attribute_value_is_never_text() {
        assert_eq!(
            text(
                "<p><span class=\"highlight\" data-annotation=\"%7B%22annotationKey%22%3A%22SV8KTW3C%22%7D\">“As a minimal requirement”</span> <span class=\"citation\" data-citation=\"%7B%22citationItems%22%3A%5B%5D%7D\">(<span class=\"citation-item\">Sandve et al., 2013, p. 1</span>)</span></p><p><img data-attachment-key=\"SNAP2345\" width=\"300\" height=\"200\" data-annotation=\"%7B%7D\"/><a href=\"https://example.org/?q=a>b\" title='x > y' rel=noopener>link</a></p>"
            ),
            "“As a minimal requirement” (Sandve et al., 2013, p. 1)\nlink\n"
        );
    }

    #[test]
    fn an_entity_gives_its_character_and_an_unknown_one_stays_as_written() {
        assert_eq!(
            text(
                "&lt;i&gt; &amp; &quot;q&quot; &apos;a&apos; x&nbsp;y &mdash; &rsquo; &#8217; &#x2019; &#X2019; &#146; &#39 &#0; &#xD800; &#1114112; &unknown; &amp &# &#x; AT&T"
            ),
            "<i> & \"q\" 'a' x\u{a0}y — ’ ’ ’ ’ ’ ' \u{fffd} \u{fffd} \u{fffd} &unknown; &amp &# &#x; AT&T"
        );
    }

    #[test]
    fn a_block_boundary_or_a_line_break_ends_a_line_once() {
        assert_eq!(
            text(
                "<ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul><p>a<br>b<br/><br />c</p><table><tbody><tr><td>x</td><td>y</td></tr></tbody></table><blockquote>q</blockquote><pre>code</pre><h2>Head</h2>tail"
            ),
            "one\ntwo\nnested\na\nb\nc\nx\ny\nq\ncode\nHead\ntail"
        );
    }

    #[test]
    fn the_content_of_style_and_script_is_not_text() {
        assert_eq!(
            text(
                "<style>p > span { color: red }</style><p>x</p><SCRIPT type=\"text/javascript\">if (a </b) {}</ScRiPt ><p>y</p><style>unclosed"
            ),
            "x\ny\n"
        );
    }

    #[test]
    fn malformed_html_gives_text() {
        for (html, expected) in [
            ("a < b & c", "a < b & c"),
            ("x<3 and 2>1", "x<3 and 2>1"),
            ("<p>open", "open"),
            ("end <b", "end "),
            ("<a title=\"open>rest of the note", ""),
            ("<!-- comment --><p>after</p><!-- unclosed", "after\n"),
            (
                "<!DOCTYPE html><?xml version=\"1.0\"?><![CDATA[x]]>text",
                "text",
            ),
            ("</ odd>text</>", "text"),
            ("<!-->x<!--->y<!-- a -- b --!>z", "xyz"),
            ("<", "<"),
            ("&", "&"),
            ("</", "</"),
        ] {
            assert_eq!(text(html), expected, "{html:?}");
        }
    }

    #[test]
    fn text_with_no_markup_stays_and_a_byte_that_is_not_utf8_gives_a_replacement_character() {
        assert_eq!(
            text("doi: 10.1080/15598608.2016.1258680"),
            "doi: 10.1080/15598608.2016.1258680"
        );
        assert_eq!(note_text(b"M\xffller"), "M\u{fffd}ller");
    }

    #[test]
    fn a_long_note_takes_time_in_proportion_to_its_length() {
        let fastest = |html: &str| {
            (0..3)
                .map(|_| {
                    let started = std::time::Instant::now();
                    note_text(html.as_bytes());
                    started.elapsed()
                })
                .min()
                .unwrap()
        };
        for piece in [
            "<a \"",
            "<p title=\"x\">w</p>",
            "&#",
            "&a",
            "</",
            "<!---",
            "<style></stylo>",
        ] {
            let short = piece.repeat(1 << 16);
            let long = piece.repeat(1 << 18);
            let (short, long) = (fastest(&short), fastest(&long));
            assert!(long < short * 16, "{piece:?}: {long:?} against {short:?}");
        }
    }
}
