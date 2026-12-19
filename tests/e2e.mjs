import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tests = ['smoke.mjs', 'e2e-core.mjs', 'e2e-dialogs.mjs', 'e2e-window.mjs', 'e2e-toolbar-position.mjs', 'e2e-touch.mjs', 'e2e-live.mjs', 'e2e-perf.mjs', 'e2e-feel.mjs'];
for (const test of tests) {
  console.log('\n=== ' + test + ' ===');
  const result = spawnSync(process.execPath, [path.join(here, test)], { stdio: 'inherit', env: process.env });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(test + ' failed with exit code ' + result.status);
    process.exit(result.status ?? 1);
  }
}
console.log('\nAll end-to-end suites passed.');
