// Runs the live API contract tests (src/**/*.contract.ts), one file at a time.
// `bun test` only discovers *.test.ts names, so contract files are passed as explicit paths.
// Usage: bun scripts/test-contracts.ts [path filter...] [bun test flags...]
//   bun scripts/test-contracts.ts uniprot src/platforms/chembl --only-failures
import { join } from 'path';

const ROOT = join(import.meta.dir, '..');
const TIMEOUT_MS = 150_000; // also raises the hook timeout

const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith('-'));
const filters = args.filter((arg) => !arg.startsWith('-'));

const files = [...new Bun.Glob('src/**/*.contract.ts').scanSync({ cwd: ROOT })]
  .filter((file) => filters.length === 0 || filters.some((filter) => file.includes(filter)))
  .toSorted();
if (files.length === 0) {
  console.error(`No contract tests match: ${filters.join(' ')}`);
  process.exit(1);
}

const proc = Bun.spawn(
  [process.execPath, 'test', '--isolate', `--timeout=${TIMEOUT_MS}`, ...flags, ...files.map((file) => `./${file}`)],
  { cwd: ROOT, stdio: ['inherit', 'inherit', 'inherit'] },
);
process.exit(await proc.exited);
