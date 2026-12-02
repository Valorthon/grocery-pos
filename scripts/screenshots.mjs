#!/usr/bin/env node
/**
 * Screenshots of the running dev app for PR Verification (#580, #587).
 * Not part of any gate. Headless Chromium from the local Playwright cache
 * (~/.cache/ms-playwright); this script never downloads a browser.
 *
 *   GPOS_USER=admin GPOS_PASSWORD=… node scripts/screenshots.mjs \
 *     --out /tmp/shots /admin/products/list /admin/purchasing/orders
 *
 * Options: --base <url> (default http://localhost:5173, or GPOS_BASE_URL),
 * --out <dir> (default ./screenshots, never commit them), --widths
 * 1440,768,375. Each path is saved as <slug>-<width>.png, full page.
 * The password comes from the environment only, never an argument.
 */
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        base: {
            type: 'string',
            default: process.env.GPOS_BASE_URL ?? 'http://localhost:5173',
        },
        out: { type: 'string', default: 'screenshots' },
        widths: { type: 'string', default: '1440,768,375' },
    },
});

const user = process.env.GPOS_USER;
const password = process.env.GPOS_PASSWORD;
if (!user || !password || positionals.length === 0) {
    console.error(
        'Usage: GPOS_USER=… GPOS_PASSWORD=… node scripts/screenshots.mjs [--base url] [--out dir] [--widths 1440,768,375] <path>…',
    );
    process.exit(2);
}

const widths = values.widths.split(',').map((w) => Number.parseInt(w, 10));
const out = resolve(values.out);
await mkdir(out, { recursive: true });

const slug = (path) =>
    path.replace(/^\/+/, '').replace(/[^a-z0-9]+/gi, '-') || 'home';

const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext({
        viewport: { width: widths[0], height: 900 },
        ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();

    await page.goto(new URL('/login', values.base).href);
    await page.getByLabel('Username').fill(user);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));

    for (const path of positionals) {
        for (const width of widths) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(new URL(path, values.base).href);
            await page.waitForLoadState('networkidle');
            const file = join(out, `${slug(path)}-${width}.png`);
            await page.screenshot({ path: file, fullPage: true });
            console.log(file);
        }
    }
} finally {
    await browser.close();
}
