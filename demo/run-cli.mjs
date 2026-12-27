import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function runCli(input, ...args) {
  const script = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, ...args], {
    input, encoding: 'utf8', timeout: 5000, windowsHide: true
  });
  if (result.error) throw result.error;
  return result;
}
