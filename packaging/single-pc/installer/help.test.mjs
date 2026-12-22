// The local HTML help (#614): every shipped guide becomes a page, links stay
// inside help/, and the build is deterministic.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
    buildHelp,
    GUIDES,
    HELP_FILES,
    readGuides,
    rewriteHref,
    slug,
} from './help-build.mjs';
import {
    REQUIRED_RELEASE_FILES,
    SINGLE_PC,
    sha256,
    writeHelp,
} from './bundle.mjs';

const version = '1.2.3-abc';

async function build(transform = (s) => s) {
    const sources = await readGuides(SINGLE_PC);
    for (const k of Object.keys(sources)) sources[k] = transform(sources[k]);
    return buildHelp({ sources, version });
}

const ids = (html) =>
    new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const hrefs = (html) =>
    [...html.matchAll(/\shref="([^"]*)"/g)].map((m) => m[1]);

test('every shipped guide produces a page and the contents links each', async () => {
    const files = await build();
    const paths = files.map((f) => f.path);
    assert.deepEqual(paths, [...HELP_FILES]);
    assert.deepEqual(
        GUIDES.map((g) => g.name),
        [
            'HANDOVER',
            'RECOVERY',
            'MAINTENANCE',
            'LAN-TERMINALS',
            'REPLACEMENT-PC',
            'INSTALL',
        ],
    );
    const index = files.find((f) => f.path === 'index.html').content;
    for (const g of GUIDES) {
        assert.ok(hrefs(index).includes(`${g.name}.html`), g.name);
        assert.ok(index.includes(g.when), g.name);
    }
    for (const f of HELP_FILES)
        assert.ok(REQUIRED_RELEASE_FILES.includes(`help/${f}`), f);
});

test('links resolve between pages (anchors too) and nothing leaves help/', async () => {
    const files = await build();
    const pages = new Map(files.map((f) => [f.path, f.content]));
    let crossLinks = 0;
    for (const [path, html] of pages) {
        if (!path.endsWith('.html')) continue;
        assert.doesNotMatch(
            html,
            /<script|<iframe|<img|<object|@import|url\(/i,
        );
        assert.doesNotMatch(html, /\s(?:href|src)="(?:https?:|file:|\/|\.\.)/i);
        for (const href of hrefs(html)) {
            const [file, anchor] = href.split('#');
            const target = file || path;
            assert.ok(pages.has(target), `${path}: ${href}`);
            if (anchor)
                assert.ok(
                    ids(pages.get(target)).has(anchor),
                    `${path}: ${href}`,
                );
            if (file && file !== 'help.css' && path !== 'index.html')
                crossLinks++;
        }
    }
    assert.ok(crossLinks > 5, 'the guides link to each other');
    // RECOVERY's anchors named by other guides survive the slug rule.
    for (const a of [
        'lan-address-changed',
        'lan-terminals-cannot-connect',
        'local-certificate-authority',
        'terminal-clocks',
    ])
        assert.ok(ids(pages.get('RECOVERY.html')).has(a), a);
    const css = pages.get('help.css');
    assert.doesNotMatch(css, /https?:|@import|url\(|@font-face/);
});

test('shipped pages name no Markdown files to the owner', async () => {
    for (const f of await build())
        assert.doesNotMatch(
            f.content.replace(/<[^>]*>/g, ''),
            /\b[A-Z-]+\.md\b/,
            f.path,
        );
});

test('the slug rule and link rewriting are fixed', () => {
    // GitHub's rule: lowercase, punctuation but - and _ dropped, each space a -.
    assert.equal(
        slug('A restore stopped part-way (vendor)'),
        'a-restore-stopped-part-way-vendor',
    );
    assert.equal(slug('Foo -- bar_baz'), 'foo----bar_baz');
    assert.equal(slug('4. Rejoin terminals'), '4-rejoin-terminals');
    assert.equal(
        slug('Terminal lost its label, or offline cash'),
        'terminal-lost-its-label-or-offline-cash',
    );
    assert.equal(
        rewriteHref('../diagnostics/RECOVERY.md#terminal-clocks'),
        'RECOVERY.html#terminal-clocks',
    );
    assert.equal(rewriteHref('HANDOVER.md'), 'HANDOVER.html');
    assert.equal(rewriteHref('#x'), '#x');
    assert.equal(rewriteHref('../installer/README.md'), null);
    assert.equal(rewriteHref('https://example.com/'), null);
});

test('raw HTML and external links in a guide become text', async () => {
    const files = await buildHelp({
        sources: Object.fromEntries(
            GUIDES.map((g) => [
                g.name,
                '# T\n\n<script>alert(1)</script>\n\n[x](https://e.com) ![i](https://e.com/i.png)\n',
            ]),
        ),
        version,
    });
    const html = files[1].content;
    assert.doesNotMatch(html, /<script|<img|href="https/);
    assert.match(html, /&lt;script&gt;/);
});

test('two builds are byte-identical, CRLF input included, with no dates or paths', async () => {
    const a = await build();
    const b = await build();
    const crlf = await build((s) => s.replace(/\n/g, '\r\n'));
    assert.deepEqual(b, a);
    assert.deepEqual(crlf, a);
    for (const f of a) {
        assert.doesNotMatch(f.content, /\r/);
        assert.doesNotMatch(
            f.content,
            /\b20\d\d-\d\d-\d\dT|\/home\/|C:\\Users/,
        );
    }
    assert.match(a[0].content, /Grocery POS 1\.2\.3-abc/);
});

test('writeHelp writes exactly the help files, hashed like any release file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-help-'));
    try {
        await writeHelp(dir, version);
        assert.deepEqual(
            (await readdir(join(dir, 'help'))).sort(),
            [...HELP_FILES].sort(),
        );
        const built = await build();
        for (const f of built)
            assert.equal(
                sha256(await readFile(join(dir, 'help', f.path))),
                sha256(Buffer.from(f.content)),
            );
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
