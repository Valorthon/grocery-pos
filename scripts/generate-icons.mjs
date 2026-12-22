// Generates the app and shortcut icons (#610) from the SVG sources drawn in
// packaging/single-pc/installer/icons/ (original artwork, no icon sets).
// Outputs are committed; rerun after editing an SVG:
//
//     node scripts/generate-icons.mjs
//
// Rasterised by the pinned root dev dependency `playwright` (headless
// Chromium from ~/.cache/ms-playwright, as scripts/screenshots.mjs), so the
// same SVG and Playwright version give the same PNG bytes. Each .ico holds
// PNG entries at ICO_SIZES (Windows Vista and later read PNG entries).
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ICON_DIR = join(root, 'packaging/single-pc/installer/icons');
const PUBLIC = join(root, 'apps/client/public');
export const ICO_SIZES = [16, 24, 32, 48, 64, 256];

/** A PNG-entry .ico from `[size, pngBuffer]` pairs, smallest first. */
export function packIco(images) {
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    const dir = Buffer.alloc(16 * images.length);
    let offset = header.length + dir.length;
    images.forEach(([size, png], i) => {
        const at = i * 16;
        dir.writeUInt8(size >= 256 ? 0 : size, at);
        dir.writeUInt8(size >= 256 ? 0 : size, at + 1);
        dir.writeUInt8(0, at + 2);
        dir.writeUInt8(0, at + 3);
        dir.writeUInt16LE(1, at + 4);
        dir.writeUInt16LE(32, at + 6);
        dir.writeUInt32LE(png.length, at + 8);
        dir.writeUInt32LE(offset, at + 12);
        offset += png.length;
    });
    return Buffer.concat([header, dir, ...images.map(([, png]) => png)]);
}

async function main() {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    const render = async (svg, size) => {
        await page.setViewportSize({ width: size, height: size });
        await page.setContent(
            `<html><body style="margin:0;background:transparent">` +
                `<img style="display:block;width:${size}px;height:${size}px" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`,
        );
        await page.locator('img').evaluate((img) => img.decode());
        return page.screenshot({ omitBackground: true, type: 'png' });
    };
    try {
        const names = (await readdir(ICON_DIR))
            .filter((f) => f.endsWith('.svg') && !f.includes('maskable'))
            .map((f) => f.slice(0, -4))
            .sort();
        for (const name of names) {
            const svg = await readFile(join(ICON_DIR, `${name}.svg`), 'utf8');
            const images = [];
            for (const size of ICO_SIZES)
                images.push([size, await render(svg, size)]);
            await writeFile(join(ICON_DIR, `${name}.ico`), packIco(images));
        }
        const app = await readFile(join(ICON_DIR, 'grocery-pos.svg'), 'utf8');
        const mask = await readFile(
            join(ICON_DIR, 'grocery-pos-maskable.svg'),
            'utf8',
        );
        await mkdir(PUBLIC, { recursive: true });
        await writeFile(join(PUBLIC, 'favicon.svg'), app);
        await writeFile(
            join(PUBLIC, 'favicon.ico'),
            packIco([
                [16, await render(app, 16)],
                [32, await render(app, 32)],
                [48, await render(app, 48)],
            ]),
        );
        await writeFile(join(PUBLIC, 'icon-192.png'), await render(app, 192));
        await writeFile(join(PUBLIC, 'icon-512.png'), await render(app, 512));
        await writeFile(
            join(PUBLIC, 'icon-maskable-512.png'),
            await render(mask, 512),
        );
        await writeFile(
            join(PUBLIC, 'apple-touch-icon.png'),
            await render(mask, 180),
        );
    } finally {
        await browser.close();
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
