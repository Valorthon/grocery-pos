import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import depcheck from 'depcheck';

test('patched Depcheck finds used, unused and missing dependencies', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'gpos-depcheck-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(
        join(root, 'index.js'),
        "require('used-package'); require('missing-package');",
    );
    await writeFile(
        join(root, 'gulpfile.js'),
        "const plugins = require('gulp-load-plugins')(); plugins.example();",
    );
    const result = await depcheck(root, {
        package: {
            dependencies: {
                'used-package': '1.0.0',
                'unused-package': '1.0.0',
                'gulp-load-plugins': '1.0.0',
                'gulp-example': '1.0.0',
            },
        },
        ignoreBinPackage: false,
    });

    assert.deepEqual(result.dependencies, ['unused-package']);
    assert.deepEqual(result.devDependencies, []);
    assert.deepEqual(result.missing, {
        'missing-package': [join(root, 'index.js')],
    });
    assert.deepEqual(result.invalidFiles, {});
    assert.deepEqual(result.invalidDirs, {});
    assert.deepEqual(result.using['used-package'], [join(root, 'index.js')]);
    assert.deepEqual(result.using['gulp-example'], [join(root, 'gulpfile.js')]);
});
