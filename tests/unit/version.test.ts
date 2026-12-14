import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [root + 'dist/cli.js', ...args], { encoding: 'utf8', timeout: 10000 });
describe('public version boundary', () => {
  it('prints only the preview version and succeeds without interaction', () => {
    const result = run('--version');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('0.2.0\n');
    expect(result.stderr).toBe('');
    const pkg = JSON.parse(readFileSync(root + 'package.json', 'utf8'));
    const lock = JSON.parse(readFileSync(root + 'package-lock.json', 'utf8'));
    expect(pkg.version).toBe('0.2.0');
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].version).toBe(pkg.version);
    expect(pkg.private).toBe(true);
    expect(pkg.license).toBe('MIT');
    expect(pkg.repository).toEqual({ type: 'git', url: 'https://github.com/thequietenso/backend-automation.git' });
  });
  it.each([
    ['--version', 'private-sentinel-token'], ['--version=private-sentinel-token'],
    ['--private-sentinel-token'], ['--version', '--help'], ['--help', '--version'],
    ['spec', '--version', 'private-sentinel-token'],
  ])('rejects extra or unknown input without reflecting secrets: %j', (...args) => {
    const result = run(...args);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain('private-sentinel-token');
    expect(result.stderr).not.toBe('');
  });
  it('retains help and noninteractive approval boundaries', () => {
    const help = run('--help');
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('saved JSON is never workflow authority');
    const approval = run('spec', 'approve', root + 'fixtures/specs/notes.json', '--scope', 'implement');
    expect(approval.status).toBe(1);
    expect(approval.stderr).toContain('Noninteractive approval requires');
  });
});
