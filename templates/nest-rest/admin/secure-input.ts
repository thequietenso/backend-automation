import { StringDecoder } from 'node:string_decoder';

/** Read only from the operator's TTY. No argv/environment password transport or echo. */
export async function secureInput(prompt: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('TTY required');
  return new Promise((resolve, reject) => {
    let input = '';
    // Buffer chunks need not align to UTF-8 code points (including TTY input).
    const decoder = new StringDecoder('utf8');
    const wasRaw = process.stdin.isRaw;
    const finish = (error?: Error) => {
      process.stdin.off('data', onData); process.stdin.off('end', onEnd); process.stdin.off('error', onError);
      process.stdin.setRawMode(wasRaw); process.stdin.pause(); process.stdout.write('\n');
      if (error) reject(error); else resolve(input);
      input = '';
    };
    const onEnd = () => finish(new Error('Input ended'));
    const onError = () => finish(new Error('Input failed'));
    const onData = (data: Buffer) => {
      for (const char of decoder.write(data)) {
        if (char === '\r' || char === '\n') { finish(); return; }
        if (char === '\u0003' || char === '\u0004') { finish(new Error('Input cancelled')); return; }
        if (char === '\u007f' || char === '\b') input = input.slice(0, -1);
        else if (char.codePointAt(0)! < 32) { finish(new Error('Invalid input')); return; }
        else input += char;
        if (input.length > 128) { finish(new Error('Input too long')); return; }
      }
    };
    process.stdin.setRawMode(true);
    process.stdin.on('data', onData); process.stdin.once('end', onEnd); process.stdin.once('error', onError);
    process.stdout.write(prompt); process.stdin.resume();
  });
}
