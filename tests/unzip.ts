import { inflateRawSync } from 'node:zlib';
/** Reads the entries of a ZIP file, which is what Excel and PowerPoint files are. */
export function unzip(b: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let at = b.readUInt32LE(b.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')) + 16);
  while (b.readUInt32LE(at) === 0x02014b50) {
    const method = b.readUInt16LE(at + 10), size = b.readUInt32LE(at + 20), n = b.readUInt16LE(at + 28), x = b.readUInt16LE(at + 30), c = b.readUInt16LE(at + 32), local = b.readUInt32LE(at + 42);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28), raw = b.subarray(start, start + size);
    out.set(b.toString('utf8', at + 46, at + 46 + n), method === 8 ? inflateRawSync(raw) : raw);
    at += 46 + n + x + c;
  }
  return out;
}
