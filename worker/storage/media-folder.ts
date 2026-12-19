// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Media files in a folder, named by key. A streamed put writes to
 * a `.part` file and renames it when every byte has arrived, so a cut-short upload leaves no file.
 */
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync } from "node:fs";
import { readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MediaRejectedError } from "../media/media-store";

/** A stored file. */
export interface MediaObject {
  key: string;
  size: number;
}

/** A stored file being read: its bytes, or the requested range of them. */
export interface MediaObjectBody extends MediaObject {
  range: { offset: number; length: number };
  httpEtag: string;
  body: ReadableStream<Uint8Array>;
}

/** The length each FixedLengthStream's readable side was made with, so put can check the disk first. */
const declaredLengths = new WeakMap<object, number>();

/** A pass-through that errors unless exactly `length` bytes go through; put needs a stream body to come through one. */
export class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(length: number) {
    let seen = 0;
    super({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > length) throw new Error(`The body is longer than the ${length} bytes declared.`);
        controller.enqueue(chunk);
      },
      flush() {
        if (seen !== length) throw new Error(`The body ended after ${seen} of the ${length} bytes declared.`);
      },
    });
    declaredLengths.set(this.readable, length);
  }
}

/** Reads a Range header's "bytes=a-b", "bytes=a-" and "bytes=-n" into an offset and length. */
function parseRange(headers: Headers | undefined, size: number): { offset: number; length: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(headers?.get("range") ?? "");
  if (!match) return null;
  const [, start, end] = match;
  if (!start) return { offset: size - Number(end), length: Number(end) };
  const offset = Number(start);
  return { offset, length: Math.min(end ? Number(end) + 1 : size, size) - offset };
}

function formatGigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export class MediaFolder {
  /** Free bytes on the folder's disk. Replaceable, so tests can fill the disk. */
  readFreeBytes = async (): Promise<number> => {
    const disk = await statfs(this.dir);
    return disk.bavail * disk.bsize;
  };

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  /** A key's file. Keys are ids the app made, never a path: no slashes, no leading dot. */
  private pathOf(key: string): string {
    if (!/^\w[\w.-]*$/.test(key)) throw new Error(`Not a media key: ${key}`);
    return join(this.dir, key);
  }

  async put(key: string, body: ReadableStream | ArrayBuffer | Uint8Array | string): Promise<MediaObject> {
    const path = this.pathOf(key);
    const size = body instanceof ReadableStream ? declaredLengths.get(body) : typeof body === "string" ? Buffer.byteLength(body) : body.byteLength;
    if (size === undefined) throw new Error("Stream a body through a FixedLengthStream, so its size is known before writing.");
    const free = await this.readFreeBytes();
    if (size > free) throw new MediaRejectedError(`There isn't enough free disk space for this file: it needs ${formatGigabytes(size)} and ${formatGigabytes(free)} is free.`);
    const part = `${path}.${randomUUID()}.part`;
    try {
      if (body instanceof ReadableStream) await pipeline(Readable.fromWeb(body as never), createWriteStream(part));
      else await writeFile(part, typeof body === "string" ? body : new Uint8Array(body));
      await rename(part, path);
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
    return { key, size };
  }

  async head(key: string): Promise<MediaObject | null> {
    const size = await this.readSize(key);
    return size === null ? null : { key, size };
  }

  async get(key: string, options?: { range?: Headers }): Promise<MediaObjectBody | null> {
    const size = await this.readSize(key);
    if (size === null) return null;
    const range = parseRange(options?.range, size) ?? { offset: 0, length: size };
    const file = createReadStream(this.pathOf(key), { start: range.offset, end: range.offset + range.length - 1 });
    return { key, size, range, httpEtag: `"${key}-${size}"`, body: Readable.toWeb(file) as ReadableStream<Uint8Array> };
  }

  async delete(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) await rm(this.pathOf(key), { force: true });
  }

  /** Removes the `.part` files of uploads cut off by a stop. Only at start, when no upload is running. */
  async removePartFiles(): Promise<void> {
    for (const name of await readdir(this.dir)) if (name.endsWith(".part")) await rm(join(this.dir, name), { force: true });
  }

  private async readSize(key: string): Promise<number | null> {
    try {
      return (await stat(this.pathOf(key))).size;
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
  }
}
