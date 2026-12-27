import type { IncidentDTO } from '../../../../shared/contract';

export interface ResidentActionsProps {
  incident: IncidentDTO;
  onChanged: () => void;
}

/** Slot for Dev 2 (confirm / reopen). Renders nothing until filled. */
export function ResidentActions(_props: ResidentActionsProps) {
  return null;
}

export default ResidentActions;
