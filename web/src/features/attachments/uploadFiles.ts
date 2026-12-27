/** Slot for Dev 2. No-op until the attachments module adds the endpoint. */
export async function uploadFiles(_incidentId: string, _files: File[]): Promise<void> {
  return;
}

export default uploadFiles;
