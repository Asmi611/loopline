export type Role = 'resident'|'warden'|'admin';
export type Status = 'open'|'acknowledged'|'assigned'|'in_progress'|'waiting'|'awaiting_confirmation'|'verified_closed'|'closed_unverified'|'reopened';
export type Action = 'acknowledge'|'assign'|'start'|'need_part'|'done'|'confirm'|'reopen'|'timeout'|'admin_close';
export interface IncidentDTO {
  id:string; code:number; category:string; severity:string; description:string;
  locationId:string|null; locationText:string|null; messId:string|null; messName:string|null; meal:string|null;
  status:Status; version:number; dueAt:string|null; reviewAt:string|null; occurredAt:string; createdAt:string;
  ownerName:string|null; workerName:string|null; reporterName:string|null;
  supporterCount:number; isReporter:boolean; isSupporter:boolean; reopenCount:number; flagged:boolean;
}
export interface EventDTO { id:number; action:string; oldState:string|null; newState:string|null; actorLabel:string; actorRole:string; reason:string|null; createdAt:string; }
