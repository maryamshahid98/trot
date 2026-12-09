export const BOOKING_STATUS = { PENDING_OFFICE_PAYMENT: 'pending_office_payment', CONFIRMED: 'confirmed', CHECKED_IN: 'checked_in', COMPLETED: 'completed', CANCELLED: 'cancelled', NO_SHOW: 'no_show' } as const;
export const OCCURRENCE_STATUS = { DRAFT: 'draft', CANCELLED: 'cancelled' } as const;
export const PAY_WITH = { PACKAGE: 'package', OFFICE: 'office' } as const;
export const attendanceOf = (b: { status: string; attendance?: string | null }): string | null => {
  if (b.attendance) return b.attendance;
  if (b.status === 'checked_in' || b.status === 'completed') return 'present';
  return b.status === 'no_show' ? 'absent' : null;
};
