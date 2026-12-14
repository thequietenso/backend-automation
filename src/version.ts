import { readFile } from 'node:fs/promises';

/** The package control is the single version source in source and release builds. */
export async function getVersion(): Promise<string> {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}
