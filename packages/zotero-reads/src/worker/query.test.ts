import { describe, expect, it } from "vitest";

import { cleanQuery } from "./query.ts";

describe("cleanQuery", () => {
  it("cleans bracketed citation queries without collapsing tokens", () => {
    expect(cleanQuery("[@Smith,2020; et al.]")).toBe("Smith 2020");
    expect(cleanQuery("Smith and Doe. 2020")).toBe("Smith Doe 2020");
    expect(cleanQuery("etal Smith")).toBe("etal Smith");
  });

  it("bypasses cleanup for DOI and ISBN queries", () => {
    const doi = "[https://doi.org/10.1234/Smith.2020]";
    const isbn = "ISBN: 978-1-4028-9462-6";

    expect(cleanQuery(doi)).toBe(doi);
    expect(cleanQuery(isbn)).toBe(isbn);
  });
});
