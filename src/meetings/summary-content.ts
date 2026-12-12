import { UnprocessableEntityException } from "@nestjs/common";

/**
 * Formatted points are stored as a small document tree. The server rebuilds every document from an
 * allow-list, so anything else a client sends (scripts, event handlers, unknown tags, unsafe links)
 * never reaches storage or other people's browsers.
 */

export type Mark = { type: "bold" | "italic" | "strike" | "code" } | { type: "link"; attrs: { href: string } };
export type Inline = { type: "text"; text: string; marks?: Mark[] } | { type: "hardBreak" };
export type Block =
  | { type: "paragraph"; content?: Inline[] }
  | { type: "bulletList" | "orderedList"; content: ListItem[] }
export type ListItem = { type: "listItem"; content: Block[] };
export interface Doc {
  type: "doc";
  content: Block[];
}

const SIMPLE_MARKS = new Set(["bold", "italic", "strike", "code"]);
const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const MAX_DEPTH = 6;
const MAX_NODES = 2000;
export const MAX_TEXT = 10_000;

export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const href = value.trim();
  if (href.length === 0 || href.length > 2000 || /[\u0000-\u001f\u007f\s]/.test(href)) return null;
  try {
    const url = new URL(href);
    return LINK_PROTOCOLS.has(url.protocol) ? href : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanMarks(raw: unknown): Mark[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const marks: Mark[] = [];
  for (const mark of raw) {
    if (!isRecord(mark) || typeof mark.type !== "string") continue;
    if (SIMPLE_MARKS.has(mark.type)) {
      if (!marks.some((existing) => existing.type === mark.type)) marks.push({ type: mark.type as "bold" | "italic" | "strike" | "code" });
    } else if (mark.type === "link" && isRecord(mark.attrs)) {
      const href = safeHref(mark.attrs.href);
      if (href && !marks.some((existing) => existing.type === "link")) marks.push({ type: "link", attrs: { href } });
    }
  }
  return marks.length > 0 ? marks : undefined;
}

class Budget {
  nodes = 0;
  chars = 0;
  spend(chars = 0) {
    this.nodes += 1;
    this.chars += chars;
    if (this.nodes > MAX_NODES || this.chars > MAX_TEXT) {
      throw new UnprocessableEntityException({ message: "Validation failed.", errors: { content: ["This point is too long."] } });
    }
  }
}

function cleanInline(raw: unknown, budget: Budget, out: Inline[]) {
  if (!Array.isArray(raw)) return;
  for (const node of raw) {
    if (!isRecord(node)) continue;
    if (node.type === "text" && typeof node.text === "string" && node.text.length > 0) {
      budget.spend(node.text.length);
      const marks = cleanMarks(node.marks);
      out.push({ type: "text", text: node.text, ...(marks ? { marks } : {}) });
    } else if (node.type === "hardBreak") {
      budget.spend();
      out.push({ type: "hardBreak" });
    } else if (Array.isArray(node.content)) {
      // An unknown wrapper is dropped but its text is kept.
      cleanInline(node.content, budget, out);
    }
  }
}

function cleanBlocks(raw: unknown, depth: number, budget: Budget): Block[] {
  const blocks: Block[] = [];
  if (!Array.isArray(raw)) return blocks;
  for (const node of raw) {
    if (!isRecord(node)) continue;
    if (node.type === "paragraph") {
      budget.spend();
      const content: Inline[] = [];
      cleanInline(node.content, budget, content);
      blocks.push(content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" });
    } else if ((node.type === "bulletList" || node.type === "orderedList") && depth < MAX_DEPTH) {
      budget.spend();
      const items: ListItem[] = [];
      for (const item of Array.isArray(node.content) ? node.content : []) {
        if (!isRecord(item) || item.type !== "listItem") continue;
        budget.spend();
        const content = cleanBlocks(item.content, depth + 1, budget);
        items.push({ type: "listItem", content: content.length > 0 ? content : [{ type: "paragraph" }] });
      }
      if (items.length > 0) blocks.push({ type: node.type, content: items });
    } else if (Array.isArray(node.content)) {
      blocks.push(...cleanBlocks(node.content, depth, budget));
    }
  }
  return blocks;
}

function inlineText(inline: Inline[] | undefined): string {
  return (inline ?? []).map((item) => (item.type === "text" ? item.text : "\n")).join("");
}

function blockText(block: Block): string {
  if (block.type === "paragraph") return inlineText(block.content);
  return block.content.map((item) => item.content.map(blockText).join("\n")).join("\n");
}

export function plainTextOf(doc: Doc): string {
  return doc.content.map(blockText).join("\n").trim();
}

/** Returns the cleaned document and its plain text. Throws a 422 when nothing is left to save. */
export function cleanContent(raw: unknown): { doc: Doc; plainText: string } {
  const budget = new Budget();
  const source = isRecord(raw) && raw.type === "doc" ? raw.content : undefined;
  const content = cleanBlocks(source, 0, budget);
  const doc: Doc = { type: "doc", content: content.length > 0 ? content : [{ type: "paragraph" }] };
  const plainText = plainTextOf(doc);
  if (plainText.length === 0) {
    throw new UnprocessableEntityException({ message: "Validation failed.", errors: { content: ["Write something before saving."] } });
  }
  return { doc, plainText };
}
