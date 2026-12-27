import 'dotenv/config';
import { app } from './app.js';
import { runJobs } from './core/jobs.js';

const port = Number(process.env.PORT ?? 3000);
const JOB_INTERVAL_MS = 5 * 60 * 1000;

app.listen(port, () => {
  console.log(`Loopline server listening on http://localhost:${port}`);
});

setInterval(() => {
  void runJobs().catch((err: unknown) => console.error('Job run failed:', err));
}, JOB_INTERVAL_MS).unref();
