use alloc::string::String;
use core::ops::RangeInclusive;

fn js_space(c: char) -> bool {
    matches!(c,
        '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' |
        '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn digits(b: &[u8]) -> bool {
    b.iter().all(u8::is_ascii_digit)
}

fn two(b: &[u8], first: RangeInclusive<u8>, last: RangeInclusive<u8>) -> bool {
    b.len() == 2 && first.contains(&b[0]) && last.contains(&b[1])
}

fn month(b: &[u8], zero: bool) -> bool {
    two(b, b'0'..=b'0', if zero { b'0' } else { b'1' }..=b'9') || two(b, b'1'..=b'1', b'0'..=b'2')
}

fn day(b: &[u8], zero: bool) -> bool {
    two(b, b'0'..=b'0', if zero { b'0' } else { b'1' }..=b'9')
        || two(b, b'1'..=b'2', b'0'..=b'9')
        || two(b, b'3'..=b'3', b'0'..=b'1')
}

fn date_prefix(b: &[u8], zero: bool) -> bool {
    b.len() >= 11
        && digits(&b[0..4])
        && b[4] == b'-'
        && month(&b[5..7], zero)
        && b[7] == b'-'
        && day(&b[8..10], zero)
        && b[10] == b' '
}

fn sql_datetime(b: &[u8]) -> bool {
    (b.len() == 16 || b.len() == 19)
        && date_prefix(b, false)
        && (two(&b[11..13], b'0'..=b'1', b'0'..=b'9') || two(&b[11..13], b'2'..=b'2', b'0'..=b'3'))
        && b[13] == b':'
        && two(&b[14..16], b'0'..=b'5', b'0'..=b'9')
        && (b.len() == 16 || (b[16] == b':' && two(&b[17..19], b'0'..=b'5', b'0'..=b'9')))
}

fn word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn text_year(b: &[u8]) -> String {
    for i in 0..b.len().saturating_sub(3) {
        if (b[i] == b'1' || b[i] == b'2')
            && digits(&b[i + 1..i + 4])
            && (i == 0 || !word(b[i - 1]))
            && (i + 4 == b.len() || !word(b[i + 4]))
        {
            return b[i..i + 4].iter().map(|&d| d as char).collect();
        }
    }
    String::new()
}

pub fn year(raw: &[u8]) -> String {
    if raw.is_empty() {
        return String::new();
    }
    if sql_datetime(raw) || !date_prefix(raw, true) {
        return text_year(raw);
    }
    if &raw[0..4] == b"0000" {
        return text_year(&raw[11..]);
    }
    let first = raw[0..3].iter().take_while(|&&d| d == b'0').count();
    raw[first..4].iter().map(|&d| d as char).collect()
}

fn romanesque(c: char) -> bool {
    matches!(c,
        '-' | '0'..='9' | 'a'..='z' | 'A'..='Z' | '\u{e01}'..='\u{e5b}' | '\u{c0}'..='\u{17f}' |
        '\u{370}'..='\u{3ff}' | '\u{400}'..='\u{52f}' | '\u{590}'..='\u{5d4}' |
        '\u{5d6}'..='\u{5ff}' | '\u{1f00}'..='\u{1fff}' | '\u{600}'..='\u{6ff}' |
        '\u{200c}' | '\u{200d}' | '\u{200e}' | '\u{218}'..='\u{21b}' | '\u{202a}'..='\u{202e}')
}

fn alpha(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_alphabetic())
}

fn alnum(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn variant(s: &str) -> bool {
    alnum(s) && ((5..=8).contains(&s.len()) || (s.len() == 4 && s.as_bytes()[0].is_ascii_digit()))
}

fn language_of(tag: &str) -> Option<String> {
    let mut parts = tag.split('-').peekable();
    let language = parts.next()?;
    if !alpha(language) || !matches!(language.len(), 2 | 3 | 5..=8) {
        return None;
    }
    if parts.peek().is_some_and(|s| s.len() == 4 && alpha(s)) {
        parts.next();
    }
    if parts
        .peek()
        .is_some_and(|s| (s.len() == 2 && alpha(s)) || (s.len() == 3 && digits(s.as_bytes())))
    {
        parts.next();
    }
    let mut variants: alloc::vec::Vec<String> = alloc::vec::Vec::new();
    while let Some(s) = parts.peek().copied().filter(|s| variant(s)) {
        let lower = s.to_ascii_lowercase();
        if variants.contains(&lower) {
            return None;
        }
        variants.push(lower);
        parts.next();
    }
    let mut singletons = String::new();
    while let Some(s) = parts.next() {
        if s.len() != 1 || !alnum(s) {
            return None;
        }
        let singleton = s.as_bytes()[0].to_ascii_lowercase() as char;
        let (min, private) = if singleton == 'x' {
            (1, true)
        } else {
            (2, false)
        };
        if singletons.contains(singleton) {
            return None;
        }
        singletons.push(singleton);
        let mut count = 0;
        while let Some(s) = parts.peek().copied().filter(|s| private || s.len() != 1) {
            if !alnum(s) || s.len() < min || s.len() > 8 {
                return None;
            }
            count += 1;
            parts.next();
        }
        if count == 0 {
            return None;
        }
        if private && parts.peek().is_some() {
            return None;
        }
    }
    let language = language.to_ascii_lowercase();
    if language == "zh" && variants.iter().any(|v| v == "hakka" || v == "xiang") {
        return Some(String::from("ha"));
    }
    Some(String::from(match language.as_str() {
        "chi" | "cmn" | "zho" => "zh",
        "jpn" => "ja",
        "hrr" => "jal",
        "jar" => "jgk",
        "jav" | "jaw" => "jv",
        "zha" => "za",
        _ => return Some(language),
    }))
}

fn cjk_order(raw: &str) -> bool {
    let trimmed = raw.trim_matches(js_space);
    if trimmed.is_empty() {
        return false;
    }
    language_of(trimmed)
        .or_else(|| language_of(&trimmed.replace('_', "-")))
        .is_some_and(|language| language.starts_with("ja") || language.starts_with("zh"))
}

pub fn creator_name(first: &str, last: &str, single: bool, language: &str) -> String {
    if single {
        return String::from(last);
    }
    let mut name = String::with_capacity(first.len() + last.len() + 1);
    let (a, b) = if !last.chars().any(romanesque) {
        name.push_str(last);
        name.push_str(first);
        return name;
    } else if cjk_order(language) {
        (last, first)
    } else {
        (first, last)
    };
    name.push_str(a);
    if !a.is_empty() && !b.is_empty() {
        name.push(' ');
    }
    name.push_str(b);
    name
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn year_of_a_stored_date() {
        assert_eq!(year("2015-03-00 March 2015".as_bytes()), "2015");
        assert_eq!(year("0042-00-00 42".as_bytes()), "42");
        assert_eq!(year("0000-00-00 ca. 2015".as_bytes()), "2015");
        assert_eq!(year("0000-00-00 Winter".as_bytes()), "");
        assert_eq!(year("2015-03-02 10:20".as_bytes()), "2015");
        assert_eq!(year("1999-13-01 x".as_bytes()), "1999");
        assert_eq!(year("Spring 2003".as_bytes()), "2003");
        assert_eq!(year("x2003".as_bytes()), "");
        assert_eq!(year("2003_".as_bytes()), "");
        assert_eq!(year("20031".as_bytes()), "");
        assert_eq!(year("".as_bytes()), "");
        assert_eq!(year("2015-03-02 é".as_bytes()), "2015");
        assert_eq!(year("é015-03-02 10:20".as_bytes()), "");
    }

    #[test]
    fn name_order() {
        assert_eq!(
            creator_name("Daniel", "Kahneman", false, "en"),
            "Daniel Kahneman"
        );
        assert_eq!(creator_name("", "WHO", true, ""), "WHO");
        assert_eq!(creator_name("太郎", "山田", false, "ja"), "山田太郎");
        assert_eq!(
            creator_name("Taro", "Yamada", false, "ja-JP"),
            "Yamada Taro"
        );
        assert_eq!(creator_name("Taro", "Yamada", false, "jpn"), "Yamada Taro");
        assert_eq!(
            creator_name("Taro", "Yamada", false, "ja_JP"),
            "Yamada Taro"
        );
        assert_eq!(
            creator_name("Taro", "Yamada", false, "\u{feff}ja "),
            "Yamada Taro"
        );
        assert_eq!(creator_name("Wei", "Li", false, "zh-hakka"), "Wei Li");
        assert_eq!(creator_name("Wei", "Li", false, "zh-x-hakka"), "Li Wei");
        assert_eq!(creator_name("Wei", "Li", false, "zh-CN-CN"), "Wei Li");
        assert_eq!(creator_name("Wei", "Li", false, "Japanese"), "Li Wei");
        assert_eq!(creator_name("Wei", "Li", false, "jav"), "Wei Li");
        assert_eq!(creator_name("", "Li", false, "zh"), "Li");
        assert_eq!(creator_name("", "", false, "zh"), "");
    }
}
