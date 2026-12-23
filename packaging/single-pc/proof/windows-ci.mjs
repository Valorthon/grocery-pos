// Helpers of the Windows CI workflow (.github/workflows/single-pc-windows.yml,
// #719). Never shipped in a bundle.
//
//   node windows-ci.mjs components --out <new dir> --cache <dir> <key>...
//       Downloads the named components.json archives (or takes them from the
//       cache), refuses any whose SHA-256 is not the pinned one before
//       extracting it, and places the files as in a release.
//   node windows-ci.mjs suite <package.json script>
//       Runs a `node --test` script and fails, beyond its own failures, when
//       no test passed or when a test or suite was skipped for any reason
//       that does not start with "not on Windows: ". So a suite whose binary
//       or built API is missing can never look green.
import { spawn } from 'node:child_process';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const SKIP_PREFIX = 'not on Windows: ';

/** What a TAP report ran: totals, skips and failed names. */
export function readTap(text) {
    const totals = {};
    const skipped = [];
    const failed = [];
    for (const line of text.split(/\r?\n/)) {
        const total = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(
            line,
        );
        if (total) {
            totals[total[1]] = (totals[total[1]] ?? 0) + Number(total[2]);
            continue;
        }
        const result = /^\s*(not )?ok \d+ - (.*)$/.exec(line);
        if (!result) continue;
        // A `#` inside a name is escaped as `\#`.
        const skip = /^(.*?) # SKIP ?(.*)$/.exec(result[2]);
        if (skip)
            skipped.push({
                name: unescape(skip[1]),
                reason: unescape(skip[2]),
            });
        else if (result[1]) failed.push(unescape(result[2]));
    }
    return { totals, skipped, failed };
}

function unescape(text) {
    return text.replace(/\\([\\#])/g, '$1').trim();
}

/** Why a finished suite run proves nothing, or too little; else []. */
export function suiteProblems({ totals, skipped }) {
    const problems = [];
    if (!totals.tests) problems.push('no test ran');
    else if (!totals.pass) problems.push('no test passed');
    for (const { name, reason } of skipped)
        if (!reason.startsWith(SKIP_PREFIX))
            problems.push(`"${name}" was skipped (${reason || 'no reason'})`);
    return problems;
}

/** The report shown on the run's page. */
export function suiteSummary(script, report, problems) {
    const { totals, skipped, failed } = report;
    return [
        `### ${script}`,
        '',
        `${totals.pass ?? 0} passed, ${totals.fail ?? 0} failed, ${totals.skipped ?? 0} skipped`,
        '',
        ...failed.map((name) => `- failed: ${name}`),
        ...skipped.map(({ name, reason }) => `- skipped: ${name} (${reason})`),
        ...problems.map((problem) => `- **refused: ${problem}**`),
        '',
    ].join('\n');
}

async function suite(script) {
    if (!/^test:[a-z-]+$/.test(script ?? ''))
        throw new Error('Expected a package.json test script.');
    const child = spawn('pnpm', ['run', script], {
        stdio: ['ignore', 'pipe', 'inherit'],
        shell: process.platform === 'win32', // pnpm is a .cmd there
        env: {
            ...process.env,
            NODE_OPTIONS:
                `${process.env.NODE_OPTIONS ?? ''} --test-reporter=tap`.trim(),
        },
    });
    let text = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
        text += chunk;
        process.stdout.write(chunk);
    });
    const code = await new Promise((done, fail) => {
        child.once('error', fail);
        child.once('close', done);
    });
    const report = readTap(text);
    const problems = suiteProblems(report);
    const summary = suiteSummary(script, report, problems);
    process.stdout.write(`\n${summary}`);
    if (process.env.GITHUB_STEP_SUMMARY)
        await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
    return code === 0 && !problems.length ? 0 : 1;
}

async function components(args) {
    // Imported here: reading a report needs none of the bundler.
    const { acquire, bundledComponents, placeComponent } =
        await import('../installer/bundle.mjs');
    const [, out, , cache, ...keys] = args;
    if (args[0] !== '--out' || args[2] !== '--cache' || !keys.length)
        throw new Error('Expected --out <dir> --cache <dir> <component>...');
    const pinned = bundledComponents(
        JSON.parse(
            await readFile(
                new URL('../components.json', import.meta.url),
                'utf8',
            ),
        ),
    );
    if ((await readdir(out).catch(() => [])).length)
        throw new Error(`${out} is not empty.`);
    for (const key of keys) {
        const component = pinned.find((c) => c.key === key);
        if (!component) throw new Error(`${key} is not in components.json.`);
        const bytes = await acquire(component, { cache });
        const placed = await placeComponent(component, bytes, out);
        process.stdout.write(
            `${key} ${component.version}: SHA-256 ${component.sha256} verified, ${placed.length} files\n`,
        );
    }
    return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const [command, ...args] = process.argv.slice(2);
    const run = {
        suite: () => suite(args[0]),
        components: () => components(args),
    }[command];
    if (!run) throw new Error('Expected `components` or `suite`.');
    process.exitCode = await run();
}
