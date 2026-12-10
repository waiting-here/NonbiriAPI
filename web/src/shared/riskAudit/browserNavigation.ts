import { listReturnPath } from '@shared/operations/listReturn';
import type { RiskRole } from './api';

export function browserAuditReturnPath(state: unknown, role: RiskRole) {
  const base = role === 'admin' ? '/abuse-audit' : '/steward';
  const path = listReturnPath(state, base);
  const params = new URLSearchParams(path.slice(base.length));
  return params.get('audit_tab') === 'browsers' &&
    (role === 'admin' || params.get('tab') === 'risk')
    ? path
    : undefined;
}
