import type { IncidentDTO } from '../../../../shared/contract';

export interface AffectedButtonProps {
  incident: IncidentDTO;
  onChanged: () => void;
}

/** Slot for Dev 2. Renders nothing until filled. */
export function AffectedButton(_props: AffectedButtonProps) {
  return null;
}

export default AffectedButton;
