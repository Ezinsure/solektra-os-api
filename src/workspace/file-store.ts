import { createReadStream, type ReadStream } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Injectable } from "@nestjs/common";

/** Where uploaded bytes live. The database keeps only the key and metadata. */
export interface FileStore {
  put(key: string, body: Buffer): Promise<void>;
  open(key: string): Promise<ReadStream | NodeJS.ReadableStream>;
  remove(key: string): Promise<void>;
}

export const FILE_STORE = Symbol("FILE_STORE");

/** Default store: files on the server disk under ./storage. Fine for local development. */
@Injectable()
export class LocalFileStore implements FileStore {
  constructor(private readonly root = path.join(process.cwd(), "storage")) {}

  async put(key: string, body: Buffer): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await writeFile(this.pathFor(key), body);
  }

  open(key: string): Promise<ReadStream> {
    return Promise.resolve(createReadStream(this.pathFor(key)));
  }

  async remove(key: string): Promise<void> {
    await unlink(this.pathFor(key)).catch(() => undefined);
  }

  private pathFor(key: string) {
    // Keys are UUIDs from the uploader. Never allow path traversal.
    if (!/^[0-9a-f-]{36}$/i.test(key)) throw new Error("Invalid storage key.");
    return path.join(this.root, key);
  }
}
