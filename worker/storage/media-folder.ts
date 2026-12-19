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

/** The part of a file to read: `length` bytes from `offset`. */
export interface ByteRange {
  offset: number;
  length: number;
}

/** Passes a body through, failing unless exactly `sizeBytes` bytes arrive. */
function checkLength(sizeBytes: number) {
  return async function* (source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    let seen = 0;
    for await (const chunk of source) {
      seen += chunk.byteLength;
      if (seen > sizeBytes) throw new Error(`The body is longer than the ${sizeBytes} bytes declared.`);
      yield chunk;
    }
    if (seen !== sizeBytes) throw new Error(`The body ended after ${seen} of the ${sizeBytes} bytes declared.`);
  };
}

function formatGigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** Media files on disk, under `dir`: the uploads, their thumbnails and nothing else. */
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

  /** Writes a file of `sizeBytes`, refusing it up front when the disk is too full; a body of any other length fails. */
  async put(key: string, body: ReadableStream<Uint8Array> | ArrayBuffer, sizeBytes: number): Promise<void> {
    const path = this.pathOf(key);
    const free = await this.readFreeBytes();
    if (sizeBytes > free) throw new MediaRejectedError(`There isn't enough free disk space for this file: it needs ${formatGigabytes(sizeBytes)} and ${formatGigabytes(free)} is free.`);
    const part = `${path}.${randomUUID()}.part`;
    try {
      if (body instanceof ReadableStream) await pipeline(Readable.fromWeb(body as never), checkLength(sizeBytes), createWriteStream(part));
      else if (body.byteLength !== sizeBytes) throw new Error(`The body is ${body.byteLength} bytes, not the ${sizeBytes} declared.`);
      else await writeFile(part, new Uint8Array(body));
      await rename(part, path);
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
  }

  /** A file's size, or null when there is no such file. */
  async readSizeBytes(key: string): Promise<number | null> {
    try {
      return (await stat(this.pathOf(key))).size;
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
  }

  /** A file's bytes, or the range of them; the stream errors if the file is gone. */
  read(key: string, range?: ByteRange): ReadableStream<Uint8Array> {
    const file = createReadStream(this.pathOf(key), range ? { start: range.offset, end: range.offset + range.length - 1 } : {});
    return Readable.toWeb(file) as ReadableStream<Uint8Array>;
  }

  async delete(keys: string[]): Promise<void> {
    for (const key of keys) await rm(this.pathOf(key), { force: true });
  }

  /** Removes the `.part` files of uploads cut off by a stop. Only at start, when no upload is running. */
  async removePartFiles(): Promise<void> {
    for (const name of await readdir(this.dir)) if (name.endsWith(".part")) await rm(join(this.dir, name), { force: true });
  }
}
