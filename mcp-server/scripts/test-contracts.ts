// Runs the live API contract tests (src/**/*.contract.ts): one `bun test` process per upstream API,
// in parallel. Tests that share an API stay serial in one process, so request pacing is unchanged.
// `bun test` only discovers *.test.ts names, so contract files are passed as explicit paths.
// Usage: bun scripts/test-contracts.ts [path filter...] [bun test flags...]
//   bun scripts/test-contracts.ts uniprot src/platforms/chembl --only-failures
// Flags that take a value need the `--flag=value` form; a bare value is read as a path filter.
import { join } from 'path';

const ROOT = join(import.meta.dir, '..');
const TIMEOUT_MS = 150_000; // also raises the hook timeout
const HEARTBEAT_MS = 60_000;

// Platforms that share one upstream rate limit must share a process.
const SHARED_LIMITS: Record<string, string> = {
  pubmed: 'ncbi-eutils (pubmed + clinvar)',
  clinvar: 'ncbi-eutils (pubmed + clinvar)',
};

interface Group {
  name: string;
  files: string[];
}

interface Result {
  name: string;
  seconds: number;
  matched: boolean;
  /** Why the group failed; `undefined` when it passed. */
  failure: string | undefined;
}

const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith('-'));
const filters = args.filter((arg) => !arg.startsWith('-'));
const hasNameFilter = flags.some((flag) => /^(-t|--test-name-pattern)(=|$)/.test(flag));

const files = [...new Bun.Glob('src/**/*.contract.ts').scanSync({ cwd: ROOT })]
  .filter((file) => filters.length === 0 || filters.some((filter) => file.includes(filter)))
  .toSorted();
if (files.length === 0) {
  console.error(`No contract tests match: ${filters.join(' ')}`);
  process.exit(1);
}

const platformGroups = new Map<string, Group>();
// Files outside a platform (stdio-protocol) call every API, so they run alone, after the platforms.
const crossPlatformGroups: Group[] = [];
for (const file of files) {
  const platform = /^src\/platforms\/([^/]+)\//.exec(file)?.[1];
  if (platform === undefined) {
    crossPlatformGroups.push({ name: file, files: [file] });
    continue;
  }
  const name = SHARED_LIMITS[platform] ?? platform;
  const group = platformGroups.get(name);
  if (group) group.files.push(file);
  else platformGroups.set(name, { name, files: [file] });
}
const groupCount = platformGroups.size + crossPlatformGroups.length;

/** Gives each process its own --reporter-outfile; they would overwrite a shared one. */
function groupFlags(group: Group): string[] {
  if (groupCount === 1) return flags;
  const suffix = group.name.replace(/[^\w-]+/g, '-').replace(/-+$/, '');
  return flags.map((flag) =>
    flag.startsWith('--reporter-outfile=') ? flag.replace(/(\.[^./]+)?$/, (ext) => `.${suffix}${ext}`) : flag);
}

/** Checks that bun ran every file of the group exactly once, from its closing summary line. */
function fileCountFailure(group: Group, log: string): string | undefined {
  const ran = /Ran \d+ tests? across (\d+) files?/.exec(log)?.[1];
  if (Number(ran ?? 0) === group.files.length) return undefined;
  return `ran ${ran ?? 'an unknown number of'} of ${group.files.length} contract files`;
}

// Logs of the groups still running, so an interrupted run can print them.
const running = new Map<string, string[]>();

function printBlock(name: string, status: string, log: string): void {
  process.stdout.write(`\n===== ${name}: ${status} =====\n${log.trimEnd()}\n`);
}

async function runGroup(group: Group): Promise<Result> {
  const started = performance.now();
  const chunks: string[] = [];
  running.set(group.name, chunks);

  const proc = Bun.spawn(
    [
      process.execPath, 'test', '--isolate', `--timeout=${TIMEOUT_MS}`,
      // A name filter may match nothing in some groups; the whole run still has to match something.
      ...(hasNameFilter ? ['--pass-with-no-tests'] : []),
      ...groupFlags(group), ...group.files.map((file) => `./${file}`),
    ],
    {
      cwd: ROOT,
      env: { ...process.env, ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {}) },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    },
  );
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const bytes of stream) {
      const text = decoder.decode(bytes, { stream: true });
      // A lone group has nothing to interleave with, so show its progress live.
      if (groupCount === 1) process.stdout.write(text);
      chunks.push(text);
    }
  };
  const [exitCode] = await Promise.all([proc.exited, collect(proc.stdout), collect(proc.stderr)]);
  running.delete(group.name);

  const log = chunks.join('');
  const plainLog = Bun.stripANSI(log);
  const matched = /Ran [1-9]\d* tests? across/.test(plainLog);
  let failure: string | undefined;
  if (exitCode !== 0) failure = `exit code ${exitCode}`;
  else if (!hasNameFilter) failure = fileCountFailure(group, plainLog);

  const seconds = Math.round((performance.now() - started) / 1000);
  if (groupCount > 1) printBlock(group.name, `${failure ? `FAILED, ${failure}` : 'passed'} (${seconds}s)`, log);
  return { name: group.name, seconds, matched, failure };
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (groupCount > 1) for (const [name, chunks] of running) printBlock(name, `interrupted by ${signal}`, chunks.join(''));
    process.exit(1);
  });
}
// Logs print when a group ends, so name the slow ones while they run.
const heartbeat = setInterval(() => console.log(`Still running: ${[...running.keys()].join(', ')}`), HEARTBEAT_MS);

console.log(`Running ${files.length} contract files in ${groupCount} group(s)`);
const results = await Promise.all([...platformGroups.values()].map(runGroup));
for (const group of crossPlatformGroups) results.push(await runGroup(group));
clearInterval(heartbeat);

console.log('\n===== Contract test summary =====');
for (const { name, seconds, failure } of results) {
  console.log(`${failure ? 'FAIL' : 'ok  '}  ${name} (${seconds}s)${failure ? `: ${failure}` : ''}`);
}
const matchedNothing = !results.some((result) => result.matched);
if (matchedNothing) console.error('No contract tests ran.');
process.exit(matchedNothing || results.some((result) => result.failure !== undefined) ? 1 : 0);
