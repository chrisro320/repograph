import { t } from '../i18n';
import type { ProtectReason, ReviewField } from '@contract';

const reasonText = {
  used: t.shared.protection.referencedByOfficial,
  approved: t.shared.protection.reviewApproved,
  protected_zone: t.shared.protection.inProtectedZone,
} as const;

export function protectionText(reasons: readonly ProtectReason[], fields: readonly ReviewField[]): string {
  return t.shared.protection.joinReasons(reasons.map(reason => {
    if (reason in reasonText) return reasonText[reason as keyof typeof reasonText];
    const id = reason.slice('field:'.length);
    const field = fields.find(spec => spec.id === id);
    return field?.protect_label || field?.label || t.shared.protection.protectedField(id);
  }));
}

export function protectionGuidance(reasons: readonly ProtectReason[], fields: readonly ReviewField[]): string {
  return t.shared.protection.joinGuidance(reasons.map(reason => {
    if (reason === 'used') return t.shared.protection.moveBreaksRefs;
    if (reason === 'approved') return t.shared.protection.approvedConfirmDiscard;
    if (reason === 'protected_zone') return t.shared.protection.zoneConfirmDiscard;
    const id = reason.slice('field:'.length);
    return t.shared.protection.fieldStillKept(fields.find(field => field.id === id)?.label ?? id);
  }));
}
