/**
 * Intel HEX, the format `arduino-cli compile` and every AVR tool write a program in: lines
 * of `:LLAAAATT<data>CC`, with a byte count, an address, a record type, the data and a
 * checksum. Only what AVR programs use is read: data (00), end of file (01) and the
 * segment and linear address extensions (02, 04).
 */

export class HexError extends Error {
  readonly line: number;

  constructor(line: number, message: string) {
    super(`line ${String(line)}: ${message}`);
    this.name = 'HexError';
    this.line = line;
  }
}

/** The bytes of a program, from address 0, and how far they reach. */
export interface HexImage {
  readonly bytes: Uint8Array;
  /** One past the highest address written. */
  readonly size: number;
}

/**
 * Reads an Intel HEX text into a flash image of `capacity` bytes, the unwritten bytes
 * erased (0xFF), as in a real chip. Throws a {@link HexError} naming the line of the
 * first problem: a bad character, a wrong checksum, a record past the end of the flash.
 */
export function parseIntelHex(text: string, capacity: number): HexImage {
  const bytes = new Uint8Array(capacity).fill(0xff);
  let base = 0;
  let size = 0;
  let ended = false;
  let records = 0;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const number = index + 1;
    const line = (lines[index] ?? '').trim();
    if (line === '') continue;
    if (ended) throw new HexError(number, 'there is more after the end-of-file record');
    if (!line.startsWith(':')) {
      throw new HexError(number, 'a record starts with ":"; this is not an Intel HEX file');
    }
    const body = line.slice(1);
    if (body.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(body)) {
      throw new HexError(number, 'a record is made of pairs of hexadecimal digits');
    }
    const record = new Uint8Array(body.length / 2);
    for (let k = 0; k < record.length; k++) {
      record[k] = Number.parseInt(body.slice(2 * k, 2 * k + 2), 16);
    }
    const count = record[0] ?? 0;
    if (record.length !== count + 5) {
      throw new HexError(
        number,
        `the record says ${String(count)} data bytes but holds ${String(record.length - 5)}`,
      );
    }
    let sum = 0;
    for (const value of record) sum = (sum + value) & 0xff;
    if (sum !== 0) throw new HexError(number, 'the checksum does not match: the file is damaged');
    const address = ((record[1] ?? 0) << 8) | (record[2] ?? 0);
    const type = record[3] ?? 0;
    records += 1;
    switch (type) {
      case 0x00: {
        const start = base + address;
        if (start + count > capacity) {
          throw new HexError(
            number,
            `the program reaches address 0x${(start + count).toString(16)}, past the ${String(capacity)} bytes of flash`,
          );
        }
        bytes.set(record.subarray(4, 4 + count), start);
        size = Math.max(size, start + count);
        break;
      }
      case 0x01:
        ended = true;
        break;
      case 0x02:
        base = (((record[4] ?? 0) << 8) | (record[5] ?? 0)) * 16;
        break;
      case 0x04:
        base = (((record[4] ?? 0) << 8) | (record[5] ?? 0)) * 65536;
        break;
      case 0x03:
      case 0x05:
        // Start addresses: an AVR always starts at 0 (or its boot loader).
        break;
      default:
        throw new HexError(number, `unknown record type ${String(type)}`);
    }
  }
  if (records === 0) throw new HexError(1, 'the file holds no records');
  if (!ended) throw new HexError(lines.length, 'the file ends without its end-of-file record');
  return { bytes, size };
}
