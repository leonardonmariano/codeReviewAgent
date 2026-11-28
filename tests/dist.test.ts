import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * GitHub runs dist/index.js straight from the repository, without node_modules. This
 * test runs the committed bundle the same way, in an empty folder, to prove it carries
 * all of its dependencies.
 */
describe('dist/index.js', () => {
  it('runs without node_modules and reports the unsupported event', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-review-bot-dist-'));
    try {
      copyFileSync(resolve(__dirname, '../dist/index.js'), join(dir, 'index.js'));

      const env: NodeJS.ProcessEnv = {
        PATH: process.env['PATH'],
        SystemRoot: process.env['SystemRoot'],
      };
      const result = spawnSync(process.execPath, ['index.js'], { cwd: dir, env, encoding: 'utf8' });
      const output = `${result.stdout}${result.stderr}`;

      expect(output).not.toContain('Cannot find module');
      expect(output).toContain('::error::');
      expect(output).toContain('only runs on pull_request events');
      expect(result.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
