import { job as attachmentsJob } from '../modules/attachments/jobs.js';
import { job as authJob } from '../modules/auth/jobs.js';
import { job as communityJob } from '../modules/community/jobs.js';
import { job as incidentsJob } from '../modules/incidents/jobs.js';
import { job as insightsJob } from '../modules/insights/jobs.js';
import { job as notificationsJob } from '../modules/notifications/jobs.js';
import { job as resolutionJob } from '../modules/resolution/jobs.js';
import { job as staffJob } from '../modules/staff/jobs.js';
import { job as workerJob } from '../modules/worker/jobs.js';

export interface Job {
  name: string;
  run: () => Promise<void>;
}

export const jobs: Job[] = [
  authJob,
  incidentsJob,
  communityJob,
  attachmentsJob,
  resolutionJob,
  staffJob,
  workerJob,
  insightsJob,
  notificationsJob,
];

/** Run every module job. One failing job never stops the others. */
export async function runJobs(): Promise<{ ran: string[]; failed: string[] }> {
  const ran: string[] = [];
  const failed: string[] = [];
  for (const job of jobs) {
    try {
      await job.run();
      ran.push(job.name);
    } catch (err) {
      failed.push(job.name);
      console.error(`Job "${job.name}" failed:`, err);
    }
  }
  return { ran, failed };
}
