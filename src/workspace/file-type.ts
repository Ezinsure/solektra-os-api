/**
 * A browser reports the type of an uploaded file, and the report can be false. This checks that the
 * first bytes match the type that was claimed, so a program or page cannot be stored as an image.
 */
const SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  "image/png": (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/jpeg": (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]),
  "image/gif": (bytes) => bytes.subarray(0, 6).toString("latin1") === "GIF87a" || bytes.subarray(0, 6).toString("latin1") === "GIF89a",
  "image/webp": (bytes) => bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP",
  "application/pdf": (bytes) => bytes.subarray(0, 5).toString("latin1") === "%PDF-",
  "application/zip": (bytes) => startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06]),
  "application/json": (bytes) => {
    try {
      JSON.parse(bytes.toString("utf8"));
      return true;
    } catch {
      return false;
    }
  },
  "text/plain": isText,
  "text/csv": isText,
};

export const ALLOWED_FILE_TYPES: ReadonlySet<string> = new Set(Object.keys(SIGNATURES));

export function matchesDeclaredType(bytes: Buffer, mimeType: string): boolean {
  const check = SIGNATURES[mimeType];
  return check ? bytes.length > 0 && check(bytes) : false;
}

function startsWith(bytes: Buffer, prefix: number[]): boolean {
  return prefix.every((value, index) => bytes[index] === value);
}

/** Text has no zero bytes and no markup that starts with an HTML tag or script. */
function isText(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) return false;
  return !/^\s*<(!doctype|html|script|svg)/i.test(head.toString("utf8"));
}
