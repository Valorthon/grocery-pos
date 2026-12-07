import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// #610: the app icon set (scripts/generate-icons.mjs) is listed and shipped.
const publicDir = resolve(__dirname, '..', 'public');
const indexHtml = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8');

interface ManifestIcon {
    src: string;
    sizes: string;
    type: string;
    purpose: string;
}
const manifest = JSON.parse(
    readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8'),
) as { icons: ManifestIcon[] };

function pngSize(file: string): [number, number] {
    const bytes = readFileSync(resolve(publicDir, file));
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe('app icons', () => {
    it('index.html links the favicons and the Apple touch icon', () => {
        for (const href of [
            '/favicon.ico',
            '/favicon.svg',
            '/apple-touch-icon.png',
        ]) {
            expect(indexHtml).toContain(`href="${href}"`);
            expect(existsSync(resolve(publicDir, href.slice(1)))).toBe(true);
        }
        expect(indexHtml).toMatch(/rel="apple-touch-icon"/);
        expect(pngSize('apple-touch-icon.png')).toEqual([180, 180]);
    });

    it('the manifest lists PNG 192/512 and a maskable icon that exist', () => {
        const pngs = manifest.icons.filter((i) => i.type === 'image/png');
        expect(pngs.map((i) => [i.sizes, i.purpose])).toEqual([
            ['192x192', 'any'],
            ['512x512', 'any'],
            ['512x512', 'maskable'],
        ]);
        for (const icon of manifest.icons) {
            const file = icon.src.replace(/^\//, '');
            expect(existsSync(resolve(publicDir, file))).toBe(true);
            if (icon.type === 'image/png') {
                const [w, h] = icon.sizes.split('x').map(Number);
                expect(pngSize(file)).toEqual([w, h]);
            }
        }
    });

    it('the offline shell precaches every icon file', () => {
        const config = readFileSync(
            resolve(__dirname, '..', 'vite.config.ts'),
            'utf8',
        );
        for (const file of [
            '/favicon.svg',
            '/favicon.ico',
            '/apple-touch-icon.png',
            '/icon-192.png',
            '/icon-512.png',
            '/icon-maskable-512.png',
        ])
            expect(config).toContain(`'${file}'`);
    });
});
