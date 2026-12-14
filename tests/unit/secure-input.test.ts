import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { StringDecoder } from 'node:string_decoder';
import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';

async function terminal() {
  const source = await readFile('templates/nest-rest/admin/secure-input.ts', 'utf8');
  const code = stripTypeScriptTypes(source).replace(/^import .*;\n/gm, '').replace('export async function', 'async function');
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true, isRaw: false,
    setRawMode(value: boolean) { this.isRaw = value; },
    resume() {}, pause() {},
  });
  let output = '';
  const process = { stdin, stdout: { isTTY: true, write(text: string) { output += text; } } };
  const secureInput = new Function('process', 'StringDecoder', code + '\nreturn secureInput;')(
    process, StringDecoder,
  ) as (prompt: string) => Promise<string>;
  return { stdin, secureInput, output: () => output };
}

it('decodes a password split at every UTF-8 byte without echo or replacement characters', async () => {
  const t = await terminal();
  const result = t.secureInput('Password: ');
  const password = 'fixture-é漢🔒-only';
  for (const byte of Buffer.from(password)) t.stdin.emit('data', Buffer.from([byte]));
  t.stdin.emit('data', Buffer.from('\r'));
  expect(await result).toBe(password);
  expect(t.output()).toBe('Password: \n');
  expect(t.stdin.isRaw).toBe(false);
  expect(t.stdin.listenerCount('data')).toBe(0);
});

it.each(['end', 'cancel'])('restores raw mode and discards partial UTF-8 on %s', async kind => {
  const t = await terminal();
  const result = t.secureInput('Password: ');
  const rejected = expect(result).rejects.toThrow(/ended|cancelled/);
  t.stdin.emit('data', Buffer.from([0xc3]));
  if (kind === 'end') t.stdin.emit('end');
  else t.stdin.emit('data', Buffer.from([3]));
  await rejected;
  expect(t.stdin.isRaw).toBe(false);
  expect(t.stdin.listenerCount('data')).toBe(0);
  expect(t.output()).toBe('Password: \n');
});
