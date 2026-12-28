import type { Job } from '../../core/jobs.js';
import { sweepRecentFoodIncidents } from './service.js';

export const job: Job = {
  name: 'insights',
  run: async (): Promise<void> => {
    await sweepRecentFoodIncidents();
  },
};

export default job;
