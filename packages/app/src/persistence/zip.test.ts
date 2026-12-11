import { describe, expect, it } from 'vitest';
import { crc32, zipFiles } from './zip.ts';

/** Reads the files back out of a stored zip archive, checking its structure on the way. */
function unzip(bytes: Uint8Array): { name: string; text: string; crc: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let central = view.getUint32(end + 16, true);
  const files = [];
  for (let k = 0; k < count; k++) {
    expect(view.getUint32(central, true)).toBe(0x02014b50);
    const crc = view.getUint32(central + 16, true);
    const size = view.getUint32(central + 24, true);
    const nameLength = view.getUint16(central + 28, true);
    const local = view.getUint32(central + 42, true);
    const name = decoder.decode(bytes.subarray(central + 46, central + 46 + nameLength));
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    expect(view.getUint16(local + 8, true)).toBe(0); // stored, not compressed
    const localName = view.getUint16(local + 26, true);
    const start = local + 30 + localName;
    files.push({ name, text: decoder.decode(bytes.subarray(start, start + size)), crc });
    central += 46 + nameLength;
  }
  return files;
}

describe('zip archive', () => {
  it('computes the CRC-32 that zip uses', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('holds the files as they were given, names in UTF-8 included', () => {
    const files = [
      { name: 'resistor-copy.part.json', text: '{ "id": "resistor-copy" }\n' },
      { name: 'ldr-Ω.part.json', text: 'Ω µ °C' },
    ];

    const archive = zipFiles(files, new Date(2026, 11, 11, 23, 30, 10));
    const read = unzip(archive);

    expect(read.map(({ name, text }) => ({ name, text }))).toEqual(files);
    for (const file of read) expect(file.crc).toBe(crc32(new TextEncoder().encode(file.text)));
  });

  it('makes an empty archive of no files', () => {
    expect(unzip(zipFiles([]))).toEqual([]);
  });
});
