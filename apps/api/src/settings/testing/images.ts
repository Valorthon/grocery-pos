/** Small real images for the GCash QR specs (#705). Test-only. */
import { crc32, deflateSync } from 'node:zlib';

function chunk(type: string, data: Buffer): Buffer {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
}

/**
 * A grayscale PNG filled with `shade`; `padding` adds an ancillary chunk
 * of that many bytes.
 */
export function png(
    width = 120,
    height = width,
    { shade = 0, padding = 0 } = {},
): Buffer {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width, shade)]);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        ...(padding ? [chunk('tEXt', Buffer.alloc(padding, 65))] : []),
        chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function segment(marker: number, data: Buffer): Buffer {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(data.length + 2, 2);
    return Buffer.concat([head, data]);
}

/** The structure of a JPEG (headers, one scan, end marker). */
export function jpeg(width = 120, height = width, frame = 0xc0): Buffer {
    const sof = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
    sof.writeUInt16BE(height, 1);
    sof.writeUInt16BE(width, 3);
    return Buffer.concat([
        Buffer.from([0xff, 0xd8]),
        segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
        segment(frame, sof),
        segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
        Buffer.from([0x12, 0x34, 0xff, 0xd9]),
    ]);
}
