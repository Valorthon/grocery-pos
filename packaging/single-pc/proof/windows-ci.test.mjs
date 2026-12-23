import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
    SKIP_PREFIX,
    readTap,
    suiteProblems,
    suiteSummary,
} from './windows-ci.mjs';

/** The real TAP report of a test file with this body. */
async function report(t, body) {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-windows-ci-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, 'x.test.mjs');
    await writeFile(
        file,
        `import { describe, test } from 'node:test';\n${body}`,
    );
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // else the nested run reports to this one
    delete env.NODE_OPTIONS;
    const run = spawnSync(
        process.execPath,
        ['--test', '--test-reporter=tap', file],
        { encoding: 'utf8', env },
    );
    return readTap(run.stdout);
}

test('a suite that passed is accepted, with skips that say why not on Windows', async (t) => {
    const read = await report(
        t,
        `test('runs # 1', () => {});
         describe('group', () => {
             test('modes', { skip: '${SKIP_PREFIX}POSIX modes (#719)' }, () => {});
         });`,
    );
    assert.equal(read.totals.pass, 1);
    assert.deepEqual(read.skipped, [
        { name: 'modes', reason: `${SKIP_PREFIX}POSIX modes (#719)` },
    ]);
    assert.deepEqual(suiteProblems(read), []);
    assert.match(
        suiteSummary('test:x', read, []),
        /1 passed, 0 failed, 1 skipped\n\n- skipped: modes \(not on Windows/,
    );
});

test('a suite that ran nothing, or skipped its real tests, is refused', async (t) => {
    assert.deepEqual(suiteProblems(readTap('')), ['no test ran']);
    // Each passes `node --test` with exit code 0.
    const bare = await report(
        t,
        `test('helper', () => {});
         describe('real database', { skip: true }, () => { test('a', () => {}); });`,
    );
    assert.equal(bare.totals.pass, 1);
    assert.deepEqual(suiteProblems(bare), [
        '"real database" was skipped (no reason)',
    ]);
    const all = await report(
        t,
        `test('a', { skip: 'GPOS_TEST_MONGOD not set' }, () => {});`,
    );
    assert.deepEqual(suiteProblems(all), [
        'no test passed',
        '"a" was skipped (GPOS_TEST_MONGOD not set)',
    ]);
    const excused = await report(
        t,
        `test('a', { skip: '${SKIP_PREFIX}x' }, () => {});`,
    );
    assert.deepEqual(suiteProblems(excused), ['no test passed']);
});

test('failed tests are named in the summary', async (t) => {
    const read = await report(t, `test('b', () => { throw new Error('x'); });`);
    assert.deepEqual(read.failed, ['b']);
    assert.match(suiteSummary('test:x', read, []), /- failed: b/);
});
