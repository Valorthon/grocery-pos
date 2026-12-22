import { createHash } from 'node:crypto';
import {
    ErrorCode,
    GCASH_QR_LIMITS,
    GCASH_QR_TOO_LARGE,
} from '@grocery-pos/contracts';
import { readGcashQrImage } from './gcash-qr.image';
import { jpeg, png } from './testing/images';

const b64 = (bytes: Buffer | string) => Buffer.from(bytes).toString('base64');
const { DIMENSION_MIN: MIN, DIMENSION_MAX: MAX } = GCASH_QR_LIMITS;

describe('readGcashQrImage (#705)', () => {
    it.each([
        ['a PNG', png(), 'image/png'],
        ['the smallest PNG', png(MIN), 'image/png'],
        ['the largest PNG', png(MAX), 'image/png'],
        ['a JPEG', jpeg(), 'image/jpeg'],
        ['a progressive JPEG', jpeg(MAX, MIN, 0xc2), 'image/jpeg'],
    ])('accepts %s and hashes its bytes', (_label, bytes, mimeType) => {
        expect(readGcashQrImage(b64(bytes))).toEqual({
            mimeType,
            data: b64(bytes),
            sha256: createHash('sha256').update(bytes).digest('hex'),
        });
    });

    const TYPE = 'Choose a PNG or JPEG image.';
    const DAMAGED = 'The image is damaged or incomplete. Choose another one.';
    const SIZE = `The image must be ${MIN} to ${MAX} pixels wide and tall.`;
    const UNREADABLE = 'The image could not be read. Choose it again.';
    const whole = png();
    const photo = jpeg();
    const notIhdr = Buffer.from(whole);
    notIhdr.write('tEXt', 12, 'latin1');
    const noData = Buffer.concat([whole.subarray(0, 33), whole.subarray(-12)]);
    const badSegment = Buffer.from(photo);
    badSegment.writeUInt16BE(0, 4);

    it.each([
        ['an SVG', b64('<svg xmlns="http://www.w3.org/2000/svg"/>'), TYPE],
        ['a GIF', b64('GIF89a..........'), TYPE],
        ['plain text', b64('not an image'), TYPE],
        ['a cut-off PNG', b64(whole.subarray(0, -5)), DAMAGED],
        ['a bare PNG signature', b64(whole.subarray(0, 8)), DAMAGED],
        ['a PNG not starting with IHDR', b64(notIhdr), DAMAGED],
        ['a PNG without image data', b64(noData), DAMAGED],
        [
            'a PNG with something appended',
            b64(Buffer.concat([whole, Buffer.from('<script>')])),
            DAMAGED,
        ],
        ['a cut-off JPEG', b64(photo.subarray(0, -2)), DAMAGED],
        ['a JPEG without a scan', b64(Buffer.from('ffd8ffd9', 'hex')), DAMAGED],
        ['a JPEG with a bad segment', b64(badSegment), DAMAGED],
        ['a JPEG without a known frame', b64(jpeg(120, 120, 0xc4)), DAMAGED],
        ['a too small PNG', b64(png(MIN - 1, MIN)), SIZE],
        ['a too large PNG', b64(png(MIN, MAX + 1)), SIZE],
        ['a too large JPEG', b64(jpeg(65535)), SIZE],
        ['a data URL', `data:image/png;base64,${b64(whole)}`, UNREADABLE],
        ['base64 with a line break', `${b64(whole)}\n`, UNREADABLE],
        ['unpadded base64', b64(png(121)).replace(/=*$/, '!'), UNREADABLE],
        ['nothing', '', UNREADABLE],
        [
            'too many bytes',
            b64(png(120, 120, { padding: GCASH_QR_LIMITS.IMAGE_BYTES })),
            GCASH_QR_TOO_LARGE,
        ],
    ])('refuses %s with a plain message', (_label, text, message) => {
        let error: unknown;
        try {
            readGcashQrImage(text);
        } catch (cause) {
            error = cause;
        }
        expect(error).toMatchObject({
            code: ErrorCode.VALIDATION_INVALID_INPUT,
            message,
        });
    });
});
