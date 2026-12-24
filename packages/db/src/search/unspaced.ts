/** The inside of a regex character class: the characters that the Search Tokenizer makes a token each. They are eight scripts, and the sound marks of kana, which Unicode puts in no one script. */
export const UNSPACED =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}\\u{3099}\\u{309A}\\u{30FC}\\u{FF70}\\u{FF9E}\\u{FF9F}";
