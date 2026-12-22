// The local HTML help (#614). Build machine only: bundle.mjs converts the
// shipped Markdown guides into static pages under release/help/, plus a
// contents page. Nothing here runs on the store PC; `marked` (a build-time
// dev dependency) is imported only when building, so importing this module
// (bundle.mjs, which install.mjs loads) never needs it.
//
// Deterministic: the same guides and lockfile give byte-identical pages. No
// date, path, user or locale goes into the output; input is LF-normalised;
// anchors come from one slug rule; the contents order is GUIDES' order.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Shipped guides in contents order, with when to use each (fixed). */
export const GUIDES = Object.freeze([
    {
        name: 'HANDOVER',
        source: 'operations/HANDOVER.md',
        when: 'Start here after the installation: your first login, the daily routine and who to call.',
    },
    {
        name: 'RECOVERY',
        source: 'diagnostics/RECOVERY.md',
        when: 'When something goes wrong: what each check result means and what to do.',
    },
    {
        name: 'MAINTENANCE',
        source: 'operations/MAINTENANCE.md',
        when: 'Backups, USB exports and upgrades: the routine that keeps the store safe.',
    },
    {
        name: 'LAN-TERMINALS',
        source: 'operations/LAN-TERMINALS.md',
        when: 'Adding, rejoining or removing other PCs (terminals) on the shop network.',
    },
    {
        name: 'REPLACEMENT-PC',
        source: 'operations/REPLACEMENT-PC.md',
        when: 'When the store PC is lost, broken or replaced: restoring onto a new PC.',
    },
    {
        name: 'INSTALL',
        source: 'operations/INSTALL.md',
        when: 'For the vendor: the order of the installation steps.',
    },
]);

export const STYLESHEET = 'help.css';

const CSS = `body { font-family: system-ui, "Segoe UI", sans-serif; line-height: 1.5; color: #1c2b22; background: #fbfcfa; margin: 0; }
main, header, footer { max-width: 50rem; margin: 0 auto; padding: 0 1.25rem; }
header { padding-top: 1rem; }
footer { padding-bottom: 2rem; color: #56635a; font-size: 0.875rem; }
a { color: #1d6b3f; }
a:focus-visible { outline: 3px solid #1d6b3f; outline-offset: 2px; }
code, pre { font-family: Consolas, "Courier New", monospace; font-size: 0.9em; background: #eef2ec; }
code { padding: 0 0.2em; border-radius: 3px; }
pre { padding: 0.75rem; overflow-x: auto; border-radius: 4px; }
pre code { padding: 0; background: none; }
table { border-collapse: collapse; }
th, td { border: 1px solid #c9d3c6; padding: 0.3rem 0.5rem; text-align: left; vertical-align: top; }
dt { font-weight: 600; margin-top: 0.75rem; }
dd { margin-left: 0; }
`;

/** One slug rule for every heading anchor (GitHub style). */
export function slug(text) {
    return text
        .toLowerCase()
        .trim()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-');
}

const escapeHtml = (s) =>
    s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

const unescapeHtml = (s) =>
    s
        .replace(/<[^>]*>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&');

export const pageName = (name) => `${name}.html`;

/** A link target inside help/, or null when it leads outside (dropped). */
export function rewriteHref(href) {
    if (href.startsWith('#')) return href;
    const m = /^(?:\.\.\/[a-z-]+\/)?([A-Z-]+)\.md(#[^\s]*)?$/.exec(href);
    if (!m || !GUIDES.some((g) => g.name === m[1])) return null;
    return `${pageName(m[1])}${m[2] ?? ''}`;
}

function renderGuide(Marked, markdown) {
    const used = new Map();
    const marked = new Marked({
        gfm: true,
        async: false,
        renderer: {
            heading({ tokens, depth }) {
                const inner = this.parser.parseInline(tokens);
                const base = slug(unescapeHtml(inner));
                const n = used.get(base) ?? 0;
                used.set(base, n + 1);
                const id = n ? `${base}-${n}` : base;
                return `<h${depth} id="${escapeHtml(id)}">${inner}</h${depth}>\n`;
            },
            link({ href, tokens }) {
                const inner = this.parser.parseInline(tokens);
                const target = rewriteHref(href);
                return target === null
                    ? inner
                    : `<a href="${escapeHtml(target)}">${inner}</a>`;
            },
            image({ text }) {
                return escapeHtml(text);
            },
            // Raw HTML in a guide is shown as text, never passed through.
            html({ text }) {
                return escapeHtml(text);
            },
        },
    });
    return marked.parse(markdown);
}

function page({ title, version, body, back }) {
    return [
        '<!DOCTYPE html>',
        '<html lang="en">',
        '<head>',
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<title>${escapeHtml(title)} - Grocery POS help</title>`,
        `<link rel="stylesheet" href="${STYLESHEET}">`,
        '</head>',
        '<body>',
        back
            ? '<header><p><a href="index.html">Back to Grocery POS help</a></p></header>'
            : '<header></header>',
        '<main>',
        body.trimEnd(),
        '</main>',
        `<footer><p>Grocery POS ${escapeHtml(version)}</p></footer>`,
        '</body>',
        '</html>',
        '',
    ].join('\n');
}

const titleOf = (markdown, fallback) =>
    /^# (.+)$/m.exec(markdown)?.[1].trim() ?? fallback;

/**
 * The help files: `{ path, content }` (paths relative to help/), in a fixed
 * order. `sources` maps each guide name to its Markdown text.
 */
export async function buildHelp({ sources, version }) {
    const { Marked } = await import('marked');
    const files = [];
    const entries = [];
    for (const guide of GUIDES) {
        const raw = sources[guide.name];
        if (typeof raw !== 'string')
            throw new Error(`Guide ${guide.name} is missing.`);
        const markdown = raw.replace(/\r\n?/g, '\n');
        const title = unescapeHtml(titleOf(markdown, guide.name));
        files.push({
            path: pageName(guide.name),
            content: page({
                title,
                version,
                body: renderGuide(Marked, markdown),
                back: true,
            }),
        });
        entries.push(
            `<li><a href="${pageName(guide.name)}">${escapeHtml(title)}</a><br>${escapeHtml(guide.when)}</li>`,
        );
    }
    const index = page({
        title: 'Contents',
        version,
        back: false,
        body: [
            '<h1>Grocery POS help</h1>',
            '<p>These guides are on this PC and open without the app running.</p>',
            '<ul>',
            ...entries,
            '</ul>',
        ].join('\n'),
    });
    return [
        { path: 'index.html', content: index },
        ...files,
        { path: STYLESHEET, content: CSS },
    ];
}

/** Reads every shipped guide from the packaging tree. */
export async function readGuides(singlePc) {
    const sources = {};
    for (const g of GUIDES)
        sources[g.name] = await readFile(join(singlePc, g.source), 'utf8');
    return sources;
}

/** Every file name under help/ (for the required-files list). */
export const HELP_FILES = Object.freeze([
    'index.html',
    ...GUIDES.map((g) => pageName(g.name)),
    STYLESHEET,
]);
