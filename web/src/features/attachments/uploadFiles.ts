import { postAttachment } from './api';

/**
 * Upload photos one by one after the report is created. The first failure
 * throws, so ReportPage can show "Report saved, photo failed".
 */
export async function uploadFiles(incidentId: string, files: File[]): Promise<void> {
  for (const file of files) {
    await postAttachment(incidentId, file);
  }
}

export default uploadFiles;
