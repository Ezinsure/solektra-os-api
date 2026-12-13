import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Every text field and every list in a request class must have an upper bound. Without one a
 * caller can send a very large value that is stored, searched, or hashed. The check reads the
 * source, so a new field cannot be added without a bound (QUALITY_STANDARDS.md section 8.1).
 */
const BOUNDED_TEXT = ["@MaxLength(", "@IsIn(", "@IsUUID(", "@IsEnum(", "@IsISO8601(", "@Matches(", "@IsEmail(", "@IsDateString(", "@IsDateOnly("];

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) return files(full);
    return full.endsWith(".dto.ts") ? [full] : [];
  });
}

interface Field {
  file: string;
  name: string;
  decorators: string[];
}

function fieldsOf(file: string): Field[] {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const fields: Field[] = [];
  let pending: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("@")) {
      pending.push(line);
      continue;
    }
    const property = /^(?:readonly\s+)?([A-Za-z_]\w*)[?!]?\s*[:=]/.exec(line);
    if (property && pending.length > 0) fields.push({ file: path.basename(file), name: property[1], decorators: pending });
    pending = [];
  }
  return fields;
}

describe("request classes are bounded", () => {
  const all = files(path.join(__dirname, "..")).flatMap(fieldsOf);

  it("finds the request classes", () => {
    expect(all.length).toBeGreaterThan(50);
  });

  it("gives every text field a maximum length or a fixed format", () => {
    const missing = all
      .filter((field) => field.decorators.some((line) => line.startsWith("@IsString(")))
      .filter((field) => !field.decorators.some((line) => BOUNDED_TEXT.some((marker) => line.startsWith(marker))))
      .map((field) => `${field.file}: ${field.name}`);
    expect(missing).toEqual([]);
  });

  it("gives every list a maximum size", () => {
    const missing = all
      .filter((field) => field.decorators.some((line) => line.startsWith("@IsArray(")))
      .filter((field) => !field.decorators.some((line) => line.startsWith("@ArrayMaxSize(")))
      .map((field) => `${field.file}: ${field.name}`);
    expect(missing).toEqual([]);
  });

  it("bounds every number", () => {
    const missing = all
      .filter((field) => field.decorators.some((line) => line.startsWith("@IsInt(") || line.startsWith("@IsNumber(")))
      .filter((field) => !field.decorators.some((line) => line.startsWith("@Max(") || line.startsWith("@IsIn(")))
      .map((field) => `${field.file}: ${field.name}`);
    expect(missing).toEqual([]);
  });
});
