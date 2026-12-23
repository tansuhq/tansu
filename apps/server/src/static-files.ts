import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

// What the server sends of a static file: its bytes, the same bytes gzipped
// when that saves something, and an ETag of the content. Each file is read
// and compressed once, then again only when it changes on disk. Only files
// go through here, never an API answer: compressing a secret beside text a
// stranger chose would let its length give the secret away.

export type StaticBody = { bytes: Uint8Array<ArrayBuffer>; gzipped: Uint8Array<ArrayBuffer> | null; etag: string };

/** Below this many bytes gzip saves too little to be worth a header. */
const MIN_GZIP_BYTES = 1024;
/** A larger file is sent as it is and read each time, so a plugin cannot fill the memory with one. */
const MAX_KEPT_BYTES = 4 * 1024 * 1024;

const compress = promisify(gzip);

/** The body for `content`; `text` says whether it is worth compressing. */
export async function staticBody(content: Uint8Array, text: boolean): Promise<StaticBody> {
  const bytes = new Uint8Array(content);
  const etag = `W/"${createHash("sha256").update(bytes).digest("base64url").slice(0, 27)}"`;
  if (!text || bytes.length < MIN_GZIP_BYTES || bytes.length > MAX_KEPT_BYTES) return { bytes, gzipped: null, etag };
  const gzipped = new Uint8Array(await compress(bytes));
  return { bytes, gzipped: gzipped.length < bytes.length ? gzipped : null, etag };
}

/** Reads files through a cache checked against each file's size and time. */
export function createStaticFiles(): (file: string, text: boolean) => Promise<StaticBody> {
  const kept = new Map<string, { stamp: string; body: Promise<StaticBody> }>();
  return async (file, text) => {
    const { size, mtimeMs } = await stat(file);
    const read = async () => staticBody(await readFile(file), text);
    if (size > MAX_KEPT_BYTES) return read();
    const stamp = `${size}-${mtimeMs}`;
    const known = kept.get(file);
    if (known?.stamp === stamp) return known.body;
    const body = read();
    kept.set(file, { stamp, body });
    // A read that failed is tried again, not remembered.
    body.catch(() => kept.delete(file));
    return body;
  };
}

/** Whether `Accept-Encoding` takes gzip. */
export function acceptsGzip(header: string | undefined): boolean {
  return (header ?? "").split(",").some((part) => {
    const [name, ...parameters] = part.split(";").map((piece) => piece.trim().toLowerCase());
    return name === "gzip" && !parameters.some((parameter) => /^q=0(\.0*)?$/.test(parameter));
  });
}

/** Whether `If-None-Match` names `etag`: the browser's copy is still good. */
export function matchesEtag(header: string | undefined, etag: string): boolean {
  const opaque = (tag: string) => tag.trim().replace(/^W\//, "");
  return (header ?? "").split(",").some((tag) => tag.trim() === "*" || opaque(tag) === opaque(etag));
}
