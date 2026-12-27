import type { Job } from '../../core/jobs.js';

// Placeholder job. The owner of this module fills in run().
export const job: Job = {
  name: 'notifications',
  run: async (): Promise<void> => {},
};

export default job;
