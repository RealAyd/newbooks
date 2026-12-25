import { crc32 } from 'node:zlib';

/** A plain ZIP file with stored entries. Enough for an evidence pack, with no dependency. */
export function zip(files: { name: string; data: Uint8Array | string }[]): Buffer {
  const parts: Buffer[] = [], dir: Buffer[] = [];
  let at = 0;
  const seen = new Map<string, number>();
  for (const f of files) {
    let clean = f.name.replace(/[\u0000-\u001f\\:*?"<>|]+/g, ' ').replace(/(^|\/)\.+(?=\/|$)/g, '$1_').replace(/^\/+/, '');
    const n = seen.get(clean) ?? 0; seen.set(clean, n + 1);
    if (n) clean = clean.replace(/(\.[^./]+)?$/, (e) => ` (${n + 1})${e}`);
    const name = Buffer.from(clean, 'utf8'), data = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : Buffer.from(f.data), crc = crc32(data);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); // version, names are UTF-8
    common.writeUInt16LE(0, 4); common.writeUInt16LE(0, 6); common.writeUInt16LE(0x21, 8); // stored, 1 January 1980
    common.writeUInt32LE(crc, 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(data.length, 18); common.writeUInt16LE(name.length, 22);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), common, name, data);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10);
    dir.push(Buffer.from('PK\x01\x02', 'latin1'), Buffer.from([20, 0]), common, tail.subarray(0), name);
    at += 4 + 26 + name.length + data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}
