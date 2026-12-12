import { cleanContent, safeHref } from "./summary-content";

const text = (value: string, marks?: unknown[]) => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const doc = (...content: unknown[]) => ({ type: "doc", content });

describe("summary content", () => {
  it("keeps allowed formatting and builds the plain text", () => {
    const { doc: cleaned, plainText } = cleanContent(
      doc(
        { type: "paragraph", content: [text("Ship "), text("it", [{ type: "bold" }, { type: "italic" }]), { type: "hardBreak" }, text("now")] },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("one")] }, { type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("nested")] }] }] }] }] },
      ),
    );
    expect(plainText).toBe("Ship it\nnow\none\nnested");
    expect(cleaned.content).toHaveLength(2);
  });

  it("drops unknown nodes, unknown marks, and event handlers but keeps the text", () => {
    const { doc: cleaned, plainText } = cleanContent(
      doc({
        type: "paragraph",
        attrs: { onclick: "alert(1)" },
        content: [
          { type: "script", content: [text("kept text")] },
          text("styled", [{ type: "textStyle", attrs: { color: "red" } }, { type: "bold", attrs: { onmouseover: "x" } }]),
        ],
      }),
    );
    expect(plainText).toBe("kept textstyled");
    expect(JSON.stringify(cleaned)).not.toMatch(/onclick|onmouseover|script|textStyle|color/);
  });

  it("allows safe links and removes unsafe ones", () => {
    expect(safeHref("https://solektra.rw/a?b=1")).toBe("https://solektra.rw/a?b=1");
    expect(safeHref("mailto:team@solektra.rw")).toBe("mailto:team@solektra.rw");
    for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "data:text/html;base64,AAAA", "vbscript:x", "//evil.example", "/relative", "https://a b.example", ""]) {
      expect(safeHref(bad)).toBeNull();
    }
    const { doc: cleaned } = cleanContent(
      doc({ type: "paragraph", content: [text("bad", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]), text("good", [{ type: "link", attrs: { href: "https://solektra.rw" } }])] }),
    );
    const marks = JSON.stringify(cleaned);
    expect(marks).not.toContain("javascript");
    expect(marks).toContain("https://solektra.rw");
  });

  it("refuses empty content and content that is too long", () => {
    expect(() => cleanContent(doc({ type: "paragraph" }))).toThrow(/Validation failed|Write something/);
    expect(() => cleanContent("<script>alert(1)</script>")).toThrow();
    expect(() => cleanContent(doc({ type: "paragraph", content: [text("x".repeat(10_001))] }))).toThrow();
  });

  it("limits how deep lists can nest", () => {
    let inner: unknown = { type: "paragraph", content: [text("deep")] };
    for (let level = 0; level < 12; level++) inner = { type: "bulletList", content: [{ type: "listItem", content: [inner] }] };
    const { plainText } = cleanContent(doc(inner, { type: "paragraph", content: [text("after")] }));
    expect(plainText).toContain("after");
  });
});
