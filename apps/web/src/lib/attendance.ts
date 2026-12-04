/** Whether the rider was there: "present", "late", "absent" or "excused", and nothing until that is known. */
export function attendanceOf(b: { status: string; attendance?: string | null }): string | null {
  if (b.attendance) return b.attendance;
  if (b.status === 'checked_in' || b.status === 'completed') return 'present';
  return b.status === 'no_show' ? 'absent' : null;
}
