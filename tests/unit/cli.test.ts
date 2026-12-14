import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { validateSpec } from '../../src/spec/validate.js';
import { approveSpec } from '../../src/spec/approval.js';

const cli = new URL('../../dist/cli.js', import.meta.url).pathname;
const fixture = new URL('../../fixtures/specs/notes.json', import.meta.url).pathname;
const fixtureRevision = JSON.parse(readFileSync(fixture, 'utf8')).revision;
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {encoding:'utf8', timeout:10000});
const temporary = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'backend-kit-'));
  try { fn(dir); } finally { rmSync(dir, {recursive:true, force:true}); }
};
describe('backend-kit CLI', () => {
  it('validates_and_renders_the_actual_fixture', () => {
    const valid = run('spec', 'validate', fixture);
    expect(valid.status).toBe(0); expect(JSON.parse(valid.stdout)).toMatchObject({valid:true, revision:fixtureRevision});
    const rendered = run('spec', 'render', fixture);
    expect(rendered.status).toBe(0); expect(rendered.stdout).toContain('"lifetimeSeconds": 604800');
  });
  it('never_mints_noninteractive_approval_or_accepts_yes_flags', () => temporary(dir => {
    const out = join(dir,'receipt.json');
    for (const flags of [[], ['--yes'], ['--non-interactive']]) {
      const result = run('spec','approve',fixture,'--scope','implement','--out',out,...flags);
      expect(result.status).toBe(1); expect(existsSync(out)).toBe(false);
    }
  }));
  it('accepts_a_separately_supplied_matching_receipt_without_reminting', () => temporary(dir => {
    const receipt = approveSpec(validateSpec(JSON.parse(readFileSync(fixture,'utf8'))), 'implement');
    const path = join(dir,'approved.json'); writeFileSync(path, JSON.stringify(receipt));
    const result = run('spec','approve',fixture,'--scope','implement','--receipt',path);
    expect(result.status).toBe(0); expect(JSON.parse(result.stdout)).toEqual(receipt);
    const wrong = run('spec','approve',fixture,'--scope','dependency-upgrade','--receipt',path);
    expect(wrong.status).toBe(1);
    const changed = JSON.parse(readFileSync(fixture,'utf8')); changed.targetRoot = '/srv/other';
    const changedPath = join(dir,'changed.json'); writeFileSync(changedPath,JSON.stringify(changed));
    expect(run('spec','approve',changedPath,'--scope','implement','--receipt',path).status).toBe(1);
  }));
  it('does_not_overwrite_an_existing_receipt', () => temporary(dir => {
    const path = join(dir,'receipt.json');
    const receipt = approveSpec(validateSpec(JSON.parse(readFileSync(fixture,'utf8'))), 'implement');
    writeFileSync(path, JSON.stringify(receipt));
    const result = run('spec','approve',fixture,'--scope','implement','--receipt',path,'--out',path);
    expect(result.status).toBe(1); expect(JSON.parse(readFileSync(path,'utf8'))).toEqual(receipt);
  }));
  it('rejects_bad_input_without_echoing_secret_values', () => temporary(dir => {
    const input = JSON.parse(readFileSync(fixture,'utf8')); input.environment.databaseUrl = 'synthetic-private-value';
    const path = join(dir,'invalid.json'); writeFileSync(path, JSON.stringify(input));
    const result = run('spec','validate',path);
    expect(result.status).toBe(1); expect(result.stderr).not.toContain('synthetic-private-value');
    expect(result.stdout).toBe('');
    expect(run('spec','unknown',fixture).status).toBe(1);
  }));
  it.each(['approve', 'decline', 'eof'])('requires_digest_bound_interactive_confirmation: %s', response => temporary(dir => {
    const script = `import os, pty, select, subprocess, sys, time
master, slave = pty.openpty()
response = sys.argv[1]
p = subprocess.Popen(sys.argv[2:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
data = b''
deadline = time.time() + 10
sent = False
while time.time() < deadline:
    if select.select([master], [], [], 0.1)[0]:
        try: chunk = os.read(master, 65536)
        except OSError: break
        if not chunk: break
        data += chunk
        if not sent and b'Type approve ' in data and b': ' in data:
            import re
            digest = re.search(rb'Type approve ([a-f0-9]{64})', data).group(1)
            answer = b'approve ' + digest + b'\\n' if response == 'approve' else (b'wrong digest\\n' if response == 'decline' else b'\\x04')
            os.write(master, answer)
            sent = True
    if p.poll() is not None: break
if p.poll() is None: p.kill()
p.wait()
os.close(master)
print(data.decode(errors='replace'))
sys.exit(p.returncode)
`;
    const out = join(dir,'interactive.json');
    const result = spawnSync('python3',['-c',script,response,process.execPath,cli,'spec','approve',fixture,'--scope','implement','--out',out], {encoding:'utf8',timeout:15000});
    expect(result.status, result.stdout + result.stderr).toBe(response === 'approve' ? 0 : 1);
    if (response === 'approve') {
      expect(JSON.parse(readFileSync(out,'utf8'))).toMatchObject({scope:'implement',revision:fixtureRevision,targetRoot:'/srv/backend-automation/notes'});
    } else { expect(existsSync(out)).toBe(false); }
  }));
});
