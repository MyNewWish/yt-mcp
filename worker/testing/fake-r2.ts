// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** An in-memory R2 bucket: put (streams too), get with ranges, head and delete. */

/** One stored object. */
interface StoredObject {
  bytes: Uint8Array;
  contentType: string | undefined;
}

/** FixedLengthStream exists only in Workers; a pass-through is enough here. */
const runtime = globalThis as { FixedLengthStream?: unknown };
runtime.FixedLengthStream ??= class extends TransformStream {
  constructor(_length: number) {
    super();
  }
};

/** Reads "bytes=a-b", "bytes=a-" and "bytes=-n" into an offset and length. */
function parseRange(range: R2Range | Headers | undefined, size: number): { offset: number; length: number } | null {
  if (!range) return null;
  if (range instanceof Headers) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.get("range") ?? "");
    if (!match) return null;
    const [, start, end] = match;
    if (!start) return { offset: size - Number(end), length: Number(end) };
    const offset = Number(start);
    return { offset, length: (end ? Number(end) + 1 : size) - offset };
  }
  if ("suffix" in range) return { offset: size - range.suffix, length: range.suffix };
  const offset = range.offset ?? 0;
  return { offset, length: range.length ?? size - offset };
}

/** The bucket. `objects` is open for assertions. */
export class FakeR2Bucket {
  readonly objects = new Map<string, StoredObject>();

  async put(key: string, body: ReadableStream | ArrayBuffer | Uint8Array | string | Blob, options?: R2PutOptions): Promise<R2Object> {
    const bytes = new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
    this.objects.set(key, { bytes, contentType: (options?.httpMetadata as R2HTTPMetadata | undefined)?.contentType });
    return { key, size: bytes.byteLength } as R2Object;
  }

  async head(key: string): Promise<R2Object | null> {
    const stored = this.objects.get(key);
    return stored ? ({ key, size: stored.bytes.byteLength } as R2Object) : null;
  }

  async get(key: string, options?: { range?: R2Range | Headers }): Promise<R2ObjectBody | null> {
    const stored = this.objects.get(key);
    if (!stored) return null;
    const size = stored.bytes.byteLength;
    const range = parseRange(options?.range, size) ?? { offset: 0, length: size };
    const slice = stored.bytes.slice(range.offset, range.offset + range.length);
    return {
      key,
      size,
      range,
      httpEtag: `"${key}"`,
      body: new Response(slice).body!,
      arrayBuffer: async () => slice.buffer,
      writeHttpMetadata: (headers: Headers) => {
        if (stored.contentType) headers.set("content-type", stored.contentType);
      },
    } as unknown as R2ObjectBody;
  }

  async delete(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
}
