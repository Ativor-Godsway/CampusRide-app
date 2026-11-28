import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import { placeholderPdf, placeholderPng } from "./placeholders";
import { decodeUpload } from "../../services/finance/files";

describe("staging placeholder files", () => {
  it("the PNG is a real 320×200 PNG the upload check accepts", () => {
    const png = placeholderPng(120);
    expect(decodeUpload(png.toString("base64")).mime).toBe("image/png");
    expect(png.readUInt32BE(16)).toBe(320);
    expect(png.readUInt32BE(20)).toBe(200);
    const idatAt = png.indexOf("IDAT");
    const len = png.readUInt32BE(idatAt - 4);
    expect(inflateSync(png.subarray(idatAt + 4, idatAt + 4 + len)).length).toBe(200 * (1 + 320 * 3));
  });

  it("the PDF is accepted and points its xref at the right place", () => {
    const pdf = placeholderPdf("Sample (receipt)");
    expect(decodeUpload(pdf.toString("base64")).mime).toBe("application/pdf");
    const text = pdf.toString("latin1");
    const start = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe("xref");
  });
});
