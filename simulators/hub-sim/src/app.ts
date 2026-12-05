import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { logger, newId, readSecret } from '@ph/shared';
import { generateBatchAsync, type GeneratedSheet } from './generate.js';
import { hubToken, HubClient, uploadSheets, type Endpoints, type RunProgress } from './upload.js';

interface Run {
  hubId: string;
  batchId: string;
  sheets: GeneratedSheet[];
  progress: RunProgress;
}

const runInput = z.object({
  hubId: z.string().regex(/^HUB\d{2}$/),
  batchId: z.string().min(1).max(64),
  seed: z.number().int(),
  correctRate: z.number().min(0).max(1).default(0.7),
  sheets: z.array(z.object({ candidateId: z.string().min(1), shift: z.union([z.literal(1), z.literal(2), z.literal(3)]) })).min(1).max(50_000),
  faults: z
    .object({
      breakAfterN: z.number().int().nonnegative().optional(),
      uploadBatchTwiceAsHub: z.string().regex(/^HUB\d{2}$/).optional(),
      unreadableEvery: z.number().int().positive().optional(),
      corruptSheetIds: z.array(z.string()).optional(),
    })
    .default({}),
});
type RunInput = z.infer<typeof runInput>;

/**
 * Scanning hub simulator. Runs live in memory: a hub-sim restart forgets them, which is fine for
 * scenarios (the scanning service, not the hub, is the system of record).
 */
export function createHubSim(endpoints: Endpoints): { app: Express } {
  const adminKey = readSecret('sim-admin');
  const runs = new Map<string, Run>();

  async function execute(run: Run, input: RunInput, resume: boolean): Promise<void> {
    if (!resume) run.sheets = await generateBatchAsync({ ...input, ...input.faults });
    const client = new HubClient(endpoints, await hubToken(endpoints, run.hubId));
    let todo = run.sheets;
    if (resume) {
      const missing = new Set(await client.missing(run.batchId));
      todo = run.sheets.filter((s) => missing.has(s.sheetId));
      run.progress.skipped += run.sheets.length - run.progress.uploaded - run.progress.skipped - todo.length;
    } else {
      await client.openBatch(run.batchId, run.sheets);
    }
    run.progress.state = 'RUNNING';
    await uploadSheets(client, run.batchId, todo, run.progress, resume ? undefined : input.faults.breakAfterN);
    // uploadSheets mutates progress.state; re-read it through the declared type
    if ((run.progress.state as RunProgress['state']) === 'BROKEN') return;

    const twin = input.faults.uploadBatchTwiceAsHub;
    if (twin && !resume) {
      // Another hub re-sends the same batch twice: every upload must be recognised as a duplicate.
      const other = new HubClient(endpoints, await hubToken(endpoints, twin));
      const ignored: RunProgress = { state: 'RUNNING', uploaded: 0, skipped: 0, failures: [] };
      for (let i = 0; i < 2; i++) await uploadSheets(other, run.batchId, run.sheets, ignored);
      run.progress.failures.push(...ignored.failures);
    }
    run.progress.state = 'DONE';
  }

  function launch(run: Run, input: RunInput, resume: boolean) {
    // RUNNING before the caller hears back, so a status poll right after resume never sees the old BROKEN state
    run.progress.state = 'RUNNING';
    void execute(run, input, resume).catch((err) => {
      logger.error({ err, batchId: run.batchId }, 'hub run failed');
      run.progress.state = 'BROKEN';
      run.progress.failures.push({ sheetId: '*', status: 0, error: (err as Error).message });
    });
  }

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.get('/health', (_req, res) => void res.json({ status: 'ok' }));
  app.use('/admin', (req: Request, res: Response, next: NextFunction) =>
    req.header('x-sim-admin') === adminKey ? next() : void res.status(401).json({ error: 'unauthenticated' }),
  );
  const inputs = new Map<string, RunInput>();

  app.post('/admin/runs', (req, res) => {
    const input = runInput.parse(req.body);
    const runId = newId();
    // sheets are drawn in the background by execute(); the run reports RUNNING meanwhile
    const run: Run = { hubId: input.hubId, batchId: input.batchId, sheets: [], progress: { state: 'RUNNING', uploaded: 0, skipped: 0, failures: [] } };
    runs.set(runId, run);
    inputs.set(runId, input);
    launch(run, input, false);
    res.status(201).json({ runId });
  });
  app.get('/admin/runs/:runId', (req, res) => {
    const run = runs.get(req.params.runId);
    if (!run) return void res.status(404).json({ error: 'not_found' });
    res.json({ ...run.progress, failures: run.progress.failures.slice(0, 50), failureCount: run.progress.failures.length });
  });
  app.post('/admin/runs/:runId/resume', (req, res) => {
    const run = runs.get(req.params.runId);
    if (!run) return void res.status(404).json({ error: 'not_found' });
    if (run.progress.state === 'RUNNING') return void res.status(409).json({ error: 'still_running' });
    launch(run, inputs.get(req.params.runId)!, true);
    res.status(202).json({ runId: req.params.runId });
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err instanceof z.ZodError ? 400 : 500).json({ error: err instanceof z.ZodError ? 'invalid_request' : 'internal' });
  });
  return { app };
}
