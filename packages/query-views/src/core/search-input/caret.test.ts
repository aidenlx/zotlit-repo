import { describe, expect, it } from "vitest";

import {
  caretPlace,
  completeKey,
  completeValue,
  searchInUse,
  keysFor,
  writtenValue,
} from "./caret.ts";

/** Reads a text whose caret is at `|`. */
const at = (marked: string) =>
  caretPlace(marked.replace("|", ""), marked.indexOf("|"));

const brief = (marked: string) => {
  const place = at(marked);
  switch (place._tag) {
    case "None":
      return "none";
    case "Key":
      return `${place.at} ${place.excluded ? "-" : ""}[${place.typed}]`;
    case "Value":
      return `${place.excluded ? "-" : ""}${place.key} [${place.typed}] in ${place.rest}`;
  }
};

describe("caretPlace", () => {
  it.each([
    ["|", "blank []"],
    ["memory |", "gap []"],
    ["memory ta|", "word [ta]"],
    ["memory -|", "word -[]"],
    ["(ta|", "word [ta]"],
    ["ta|g:method", "none"],
    ['"working mem|', "none"],
    ['tag:"a b"|', "none"],
    ['-"working t|', "none"],
    ["(tag:a OR tag:b)|", "word [tag:b)]"],
  ])("reads the key at the caret of %s", (text, expected) => {
    expect(brief(text)).toBe(expected);
  });

  it.each([
    ["tag:|", "tag [] in null"],
    ["TAG：met|", "tag [met] in null"],
    ["ＴＡＧ:met|", "tag [met] in null"],
    ["memory tag:me|thod", "tag [me] in memory"],
    ['memory tag:"working m|', "tag [working m] in memory"],
    ['memory tag:"working m|emory" sleep', "tag [working m] in memory sleep"],
    ["memory -tag:me|", "-tag [me] in memory"],
    ["tag:a tag:b|", "tag [b] in tag:a"],
    ["memory tag:a OR tag:b| year:2020", "tag [b] in memory year:2020"],
    ["memory (tag:a OR tag:b|) sleep", "tag [b] in memory sleep"],
    ["year:2019 memory year:20|", "year [20] in memory"],
    ["-year:2019 year:20|", "year [20] in -year:2019"],
    ["year:2019 -year:20|", "-year [20] in year:2019"],
    ["memory year:..19|", "year [..19] in memory"],
    ["memory year:..|", "year [..] in memory"],
    ['memory tag:"|', "tag [] in memory"],
    ["memory (tag:| OR tag:b) type:", "tag [] in memory"],
  ])("reads the value at the caret of %s", (text, expected) => {
    expect(brief(text)).toBe(expected);
  });

  it("reads the entry at the caret of a list, and a comma of a tag as text", () => {
    expect(at("color:red,bl|,green")).toMatchObject({
      typed: "bl",
      before: ["red"],
      after: ["green"],
    });
    expect(at("tag:a,b|")).toMatchObject({ typed: "a,b", before: [] });
  });
});

it("finds a key by its start, in the language of the person too", () => {
  const labels = {
    tag: "标签",
    author: "作者",
    year: "年份",
    type: "类型",
    collection: "分类",
    color: "颜色",
    cites: "引用",
    citedby: "被引用",
  };
  const keys = (marked: string) => {
    const place = at(marked);
    return place._tag === "Key" ? keysFor(place, labels) : null;
  };
  expect(keys("co|")).toEqual(["collection", "color"]);
  expect(keys("标|")).toEqual(["tag"]);
  expect(keys("memory|")).toEqual([]);
});

describe("completion", () => {
  const complete = (marked: string, ...values: string[]) => {
    const text = marked.replace("|", "");
    const place = at(marked);
    if (place._tag === "None") return null;
    const { from, to, insert, caret } =
      place._tag === "Key"
        ? completeKey(place, "tag")
        : completeValue(text, place, values);
    const next = text.slice(0, from) + insert + text.slice(to);
    return `${next.slice(0, caret)}|${next.slice(caret)}`;
  };

  it("writes a key or a value and puts the caret where the person goes on", () => {
    expect(complete("memory -t|")).toBe("memory -tag:|");
    expect(complete("tag:me|", "method")).toBe("tag:method |");
    expect(complete('tag:"wo|" sleep', "working memory")).toBe(
      'tag:"working memory" |sleep',
    );
    expect(complete("(tag:a OR tag:|)", "b")).toBe("(tag:a OR tag:b|)");
    expect(complete("color:r|", "red", "blue")).toBe("color:red,blue |");
  });

  it.each([
    ["method", "method"],
    ["working memory", '"working memory"'],
    ["fMRI(2019)", "fMRI(2019)"],
    ["fMRI)", '"fMRI)"'],
    ["Thesis/Chapter-2", "Thesis/Chapter-2"],
  ])("writes %s so that the search reads it as one value", (value, written) => {
    expect(writtenValue("tag", value)).toBe(written);
  });
});

it("counts without another key that has no value yet", () => {
  expect(at("memory type: year:|")).toMatchObject({ rest: "memory" });
});

it.each([
  ["memory tag:", "memory     "],
  ["-tag: memory", "      memory"],
  ["memory tag:a OR tag:", "memory tag:a OR     "],
  ["memory (tag:", "memory      "],
  ['memory tag:" year:..', 'memory tag:" year:..'],
  ["tag:a color:red", "tag:a color:red"],
])("searches %j without a key that has no value yet", (text, used) => {
  expect(searchInUse(text)).toBe(used);
});
