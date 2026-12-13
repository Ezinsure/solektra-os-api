import { matchesDeclaredType } from "./file-type";

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe("uploaded file type", () => {
  it("accepts a file whose bytes match the claimed type", () => {
    expect(matchesDeclaredType(png, "image/png")).toBe(true);
    expect(matchesDeclaredType(Buffer.from("%PDF-1.7\n"), "application/pdf")).toBe(true);
    expect(matchesDeclaredType(Buffer.from('{"a":1}'), "application/json")).toBe(true);
    expect(matchesDeclaredType(Buffer.from("name,qty\nbolt,4\n"), "text/csv")).toBe(true);
  });

  it("rejects a file that claims to be an image but is not", () => {
    expect(matchesDeclaredType(Buffer.from("<html><script>alert(1)</script></html>"), "image/png")).toBe(false);
    expect(matchesDeclaredType(Buffer.from("MZ\x90\x00"), "image/jpeg")).toBe(false);
  });

  it("rejects markup and binary content declared as text", () => {
    expect(matchesDeclaredType(Buffer.from("<!DOCTYPE html><p>x</p>"), "text/plain")).toBe(false);
    expect(matchesDeclaredType(Buffer.from([0x41, 0x00, 0x42]), "text/plain")).toBe(false);
  });

  it("rejects empty files, broken JSON, and types that are not allowed", () => {
    expect(matchesDeclaredType(Buffer.alloc(0), "text/plain")).toBe(false);
    expect(matchesDeclaredType(Buffer.from("{nope"), "application/json")).toBe(false);
    expect(matchesDeclaredType(Buffer.from("hello"), "application/x-msdownload")).toBe(false);
  });
});
