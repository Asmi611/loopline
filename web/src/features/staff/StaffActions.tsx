import type { IncidentDTO } from '../../../../shared/contract';

export interface StaffActionsProps {
  incident: IncidentDTO;
  onChanged: () => void;
}

/** Slot for Dev 3 (acknowledge / assign / status). Renders nothing until filled. */
export function StaffActions(_props: StaffActionsProps) {
  return null;
}

export default StaffActions;
