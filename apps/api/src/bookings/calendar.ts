// Calendar files (RFC 5545), so a booking can be added to Google, Apple or Outlook calendar.
export interface CalendarEntry { id: string; number: string; title: string; riderName: string; place: string; startsAt: Date; endsAt: Date; pending: boolean }

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
// A lone CR also ends a line in many calendar apps, so every CR/LF form becomes a visible \n and other control characters are dropped.
// eslint-disable-next-line no-control-regex
const text = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/([,;])/g, '\\$1');

/** Lines longer than 75 bytes are continued on the next line, never splitting a character. */
function fold(line: string): string {
  const out: string[] = [''];
  let size = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (size + n > 74) {
      out.push(' ');
      size = 1;
    }
    out[out.length - 1] += ch;
    size += n;
  }
  return out.join('\r\n');
}

export function calendarFile(entries: readonly CalendarEntry[], now = new Date()): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Saddlio//Bookings//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const e of entries) {
    lines.push(
      'BEGIN:VEVENT', `UID:booking-${e.id}@trot`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(e.startsAt)}`, `DTEND:${stamp(e.endsAt)}`,
      `SUMMARY:${text(`${e.title} - ${e.riderName}`)}`, `LOCATION:${text(e.place)}`,
      `DESCRIPTION:${text(`Booking ${e.number}${e.pending ? '. Pay at the office to confirm it.' : ''}`)}`,
      `STATUS:${e.pending ? 'TENTATIVE' : 'CONFIRMED'}`, 'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
