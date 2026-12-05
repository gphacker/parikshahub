import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { logger } from '@ph/shared';
import { openCtx } from './ctx.js';
import { DEMO_SCALE, demoSeed } from './demo.js';
import { allScenarioIds, runScenario, type InvariantResult } from './scenarios/index.js';

const USAGE = 'usage: runner scenario <n|all> [--seed 1] [--scale n] | runner test | runner demo-seed [--scale 5000]';
const DEMO_SEED = 2026;

function printResults(results: InvariantResult[]): void {
  const lines = results.map((r) => `${r.scenario} | ${r.invariant} ${r.title} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.details.join('; ')}`);
  process.stdout.write(['scenario | invariant | result | details', ...lines].join('\n') + '\n');
}

async function scenarioCommand(target: string | undefined, seed: number, scale: number | undefined): Promise<number> {
  if (!target) throw new Error(USAGE);
  const ids = target === 'all' ? allScenarioIds() : [Number(target)];
  if (ids.some((id) => !Number.isInteger(id))) throw new Error(USAGE);
  const all: InvariantResult[] = [];
  for (const id of ids) all.push(...(await runScenario(id, { seed, scale })));
  printResults(all);
  return all.every((r) => r.ok) ? 0 : 1;
}

/** Unit + integration suites run against the isolated test database and Redis DB; scenarios against the live stack. */
function testCommand(): number {
  const testEnv = {
    ...process.env,
    REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://redis:6379/1',
    NODE_ENV: 'test',
  };
  const unit = spawnSync('pnpm', ['-r', '--workspace-concurrency=1', 'test'], { stdio: 'inherit', env: testEnv });
  if (unit.status !== 0) return unit.status ?? 1;
  const e2e = spawnSync('pnpm', ['--filter', 'runner', 'e2e'], { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test' } });
  return e2e.status ?? 1;
}

/** Seeds the demo exam once (a no-op when it already has an active allocation). */
async function demoSeedCommand(scale: number | undefined): Promise<number> {
  const { ctx, close } = await openCtx(0, { seed: DEMO_SEED, scale: scale ?? DEMO_SCALE });
  try {
    const outcome = await demoSeed(ctx);
    process.stdout.write(`demo seed: ${outcome}\n`);
    return 0;
  } finally {
    await close();
  }
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { seed: { type: 'string', default: '1' }, scale: { type: 'string' } },
  });
  const [command, target] = positionals;
  if (command === 'scenario') return scenarioCommand(target, Number(values.seed), values.scale ? Number(values.scale) : undefined);
  if (command === 'test') return testCommand();
  if (command === 'demo-seed') return demoSeedCommand(values.scale ? Number(values.scale) : undefined);
  throw new Error(USAGE);
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    logger.error({ err }, 'runner failed');
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  });
