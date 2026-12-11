// The words of every message, in one place. A new language is added by filling in another entry of each template; the rest of the
// system does not change. Arabic is not translated yet (the club has to decide who approves translations, BRD open decision OD-09),
// so an Arabic-speaking recipient gets the English text until then.
//
// Messages never contain medical details, only what a person needs to act on (BRD 11.1).

export type NotifyEvent =
  | 'booking.confirmed'
  | 'booking.pending_payment'
  | 'payment.received'
  | 'payment.refunded'
  | 'booking.cancelled'
  | 'class.cancelled'
  | 'coach.rides_cancelled'
  | 'coach.rider_removed'
  | 'class.changed'
  | 'auth.reset_code'
  | 'auth.welcome'
  | 'auth.staff_welcome'
  | 'auth.email_changed'
  | 'auth.account_locked'
  | 'booking.in_review'
  | 'booking.approved'
  | 'booking.review_rejected'
  | 'review.requested'
  | 'waitlist.offered'
  | 'class.reminder'
  | 'package.low_balance'
  | 'package.expiring'
  | 'document.expiring'
  | 'incident.escalated'
  | 'assessment.decided';

/**
 * essential: a person must hear it whatever their preferences (confirmations, receipts, cancellations, offers): BRD COM-002.
 * reminder: sent only on the channels the person has switched on.
 */
export const EVENT_KIND: Record<NotifyEvent, 'essential' | 'reminder'> = {
  'booking.in_review': 'essential',
  'booking.approved': 'essential',
  'booking.review_rejected': 'essential',
  'review.requested': 'essential',
  'booking.confirmed': 'essential',
  'booking.pending_payment': 'essential',
  'payment.received': 'essential',
  'payment.refunded': 'essential',
  'booking.cancelled': 'essential',
  'class.cancelled': 'essential',
  'coach.rides_cancelled': 'essential',
  'coach.rider_removed': 'essential',
  'class.changed': 'essential',
  'auth.reset_code': 'essential',
  'auth.welcome': 'essential',
  'auth.staff_welcome': 'essential',
  'auth.email_changed': 'essential',
  'auth.account_locked': 'essential',
  'waitlist.offered': 'essential',
  'class.reminder': 'reminder',
  'package.low_balance': 'reminder',
  'package.expiring': 'reminder',
  'document.expiring': 'reminder',
  'incident.escalated': 'essential',
  'assessment.decided': 'essential',
};

export type Locale = 'en' | 'ar';
export type NotifyData = Record<string, string | number | boolean | null | undefined>;
export interface RenderContext { locale: Locale; timeZone: string; currency: string }
export interface Rendered { subject: string; body: string }

const text = (v: unknown, fallback = ''): string => (v === null || v === undefined || v === '' ? fallback : String(v));

/** "Thu 26 Nov, 09:00" on the branch's own clock. */
export function when(iso: unknown, ctx: RenderContext): string {
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(ctx.locale === 'ar' ? 'ar-SA' : 'en-GB', { timeZone: ctx.timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}
export function day(iso: unknown, ctx: RenderContext): string {
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(ctx.locale === 'ar' ? 'ar-SA' : 'en-GB', { timeZone: ctx.timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}
export function money(minor: unknown, ctx: RenderContext): string {
  return `${ctx.currency} ${(Number(minor) / 100).toFixed(2)}`;
}

type Template = (d: NotifyData, ctx: RenderContext) => Rendered;

const EN: Record<NotifyEvent, Template> = {
  'booking.in_review': (d, c) => ({
    subject: `In review: ${text(d.title)}`,
    body: `Hello,\n\nWe are holding a place for ${text(d.riderName, 'your rider')} in ${text(d.title)} on ${when(d.startsAt, c)} while the club checks the documents.\n\nWe will answer by ${when(d.decideBy, c)}. If there is no decision by then, the place is released.`,
  }),
  'booking.approved': (d, c) => ({
    subject: `Approved: ${text(d.title)}`,
    body: `Hello,\n\n${text(d.riderName, 'Your rider')} is approved for ${text(d.title)} on ${when(d.startsAt, c)}.\n\nPlease pay ${money(d.amountMinor, c)} at the club office ${d.payAtSession ? 'when you arrive for it' : `by ${when(d.payBy, c)} to keep the place`}.`,
  }),
  'booking.review_rejected': (d, c) => ({
    subject: `Not approved: ${text(d.title)}`,
    body: `Hello,\n\nThe club could not approve the booking for ${text(d.riderName, 'your rider')} in ${text(d.title)} on ${when(d.startsAt, c)}, so the place has been released.\n\nReason: ${text(d.reason)}`,
  }),
  'review.requested': (d, c) => ({
    subject: `To review: ${text(d.riderName)}`,
    body: `${text(d.riderName)} is waiting for approval for ${text(d.title)} on ${when(d.startsAt, c)}. Check the documents and decide by ${when(d.decideBy, c)}, on the Bookings screen.`,
  }),
  'auth.account_locked': (d) => ({
    subject: 'Your account was locked',
    body: `Hello,\n\nThere were several wrong passwords for your account, so it is locked for ${text(d.minutes, '15')} minutes. If that was you, wait and try again, or use "Forgot password" on the sign-in page.\n\nIf it was not you, someone may be guessing your password. Tell the club, and choose a new password once you are back in.`,
  }),
  'auth.welcome': (d) => ({
    subject: `Your ${text(d.clubName, 'riding club')} account`,
    body: `Hello ${text(d.name)},\n\n${text(d.clubName, 'The club')} has set up an online account for you with this email address: ${text(d.email)}.\n\nTo sign in the first time, ${d.link ? `open ${text(d.link)}` : 'open the sign-in page'}, choose "First time here?", enter your email and use the code we send you to set your own password.\n\nThe club never knows or sends your password.`,
  }),
  'auth.staff_welcome': (d) => ({
    subject: `Your ${text(d.clubName, 'riding club')} staff account`,
    body: `Hello ${text(d.name)},\n\n${text(d.clubName, 'The club')} has set up a staff account for you.\n\nRole: ${text(d.role)}\nEmail: ${text(d.email)}\n\n${d.link ? `Open ${text(d.link)} and sign in` : 'Sign in'} with this email and the password your manager gives you. After signing in you can choose your own: open "Account security" and select "Change password".\n\nThe password is never sent by email.`,
  }),
  'auth.email_changed': (d) => ({
    subject: 'The sign-in email on your account was changed',
    body: `Hello ${text(d.name)},\n\n${text(d.clubName, 'The club')} changed the email on your account. This address can no longer be used to sign in.\n\nIf you did not ask for this, contact the club.`,
  }),
  'auth.reset_code': (d) => ({
    subject: 'Your code to choose a new password',
    body: `Hello,\n\nYour code is ${text(d.code)}. It works for ${text(d.minutes, '10')} minutes.\n\nIf you did not ask for it, you can ignore this message.`,
  }),
  'class.changed': (d, c) => ({
    subject: `Change to ${text(d.title)}`,
    body: `Hello,\n\nThe plan for ${text(d.title)} has changed. It is now on ${when(d.startsAt, c)} at ${text(d.arena)}. ${text(d.riderName, 'Your rider')} is still booked.\n\nContact the club if this does not suit you.`,
  }),
  'booking.confirmed': (d, c) => ({
    subject: `Booking confirmed: ${text(d.title)}`,
    body: `Hello,\n\n${text(d.riderName, 'Your rider')} is booked for ${text(d.title)} on ${when(d.startsAt, c)}.\n\nSee you there.`,
  }),
  'booking.pending_payment': (d, c) => ({
    subject: `Place held: ${text(d.title)}`,
    body: `Hello,\n\nWe are holding a place for ${text(d.riderName, 'your rider')} in ${text(d.title)} on ${when(d.startsAt, c)}.\n\nPlease pay ${money(d.amountMinor, c)} at the club office ${d.payAtSession ? 'when you arrive for it' : `within ${text(d.holdMinutes)} minutes to keep it. After that the place is released`}.`,
  }),
  'payment.received': (d, c) => ({
    subject: `Receipt ${text(d.receiptNumber)}`,
    body: `Hello,\n\nThank you. We received ${money(d.amountMinor, c)} for ${text(d.riderName, 'your rider')}: ${text(d.title)} on ${when(d.startsAt, c)}.\n\nReceipt number: ${text(d.receiptNumber)}. The booking is confirmed.`,
  }),
  'payment.refunded': (d, c) => ({
    subject: `Refund processed: ${money(d.amountMinor, c)}`,
    body: `Hello,\n\nWe have refunded ${money(d.amountMinor, c)} to ${text(d.riderName, 'your account')}${d.reason ? ` (${text(d.reason)})` : ''}.\n\nIt may take a few days to show with your bank if it was paid by card.`,
  }),
  'booking.cancelled': (d, c) => ({
    subject: `Booking cancelled: ${text(d.title)}`,
    body: `Hello,\n\nThe booking for ${text(d.riderName, 'your rider')} in ${text(d.title)} on ${when(d.startsAt, c)} has been cancelled${d.byClub ? ' by the club' : ''}.${d.newLevel ? `\n\nThis is because ${text(d.riderName, 'your rider')}'s level changed to ${text(d.newLevel)}. You can now book rides for the new level.` : ''}${!d.byClub ? '' : d.paid ? '\n\nWe have your payment for it. The club will arrange a refund or credit.' : '\n\nYou have not been charged, and any package class has been returned.'}`,
  }),
  'class.cancelled': (d, c) => ({
    subject: `Class cancelled: ${text(d.title)}`,
    body: `Hello,\n\nWe are sorry: ${text(d.title)} on ${when(d.startsAt, c)} has been cancelled${d.reason ? ` (${text(d.reason)})` : ''}.\n\n${d.paid ? 'We have your payment for it. The club will arrange a refund or credit.' : `You have not been charged for it, and any package class has been returned to ${text(d.riderName, 'your rider')}.`}`,
  }),
  'coach.rides_cancelled': (d) => ({
    subject: `Rides cancelled in ${text(d.arena)}`,
    body: `Hello,\n\nThese rides of yours have been cancelled${d.reason ? ` (${text(d.reason)})` : ''}:\n\n${text(d.rides)}\n\nThe riders have been told.`,
  }),
  'coach.rider_removed': (d) => ({
    subject: `${text(d.riderName)} taken off your rides`,
    body: `Hello,\n\n${text(d.riderName)}'s level changed to ${text(d.newLevel)}, so they have been taken off these rides of yours:\n\n${text(d.rides)}\n\nOther riders in them are not affected.`,
  }),
  'waitlist.offered': (d, c) => ({
    subject: `A place is free: ${text(d.title)}`,
    body: `Good news,\n\nA place has opened in ${text(d.title)} on ${when(d.startsAt, c)} for ${text(d.riderName, 'your rider')}.\n\nPlease accept it before ${when(d.offerExpiresAt, c)}, or it will be offered to the next person.`,
  }),
  'class.reminder': (d, c) => ({
    subject: `Reminder: ${text(d.title)} ${when(d.startsAt, c)}`,
    body: `Hello,\n\nA reminder that ${text(d.riderName, 'your rider')} has ${text(d.title)} on ${when(d.startsAt, c)}${d.arena ? ` in ${text(d.arena)}` : ''}.`,
  }),
  'package.low_balance': (d) => ({
    subject: 'Your package is running low',
    body: `Hello,\n\n${text(d.riderName, 'Your rider')} has ${text(d.balance)} class${Number(d.balance) === 1 ? '' : 'es'} left on ${text(d.packageName, 'their package')}.`,
  }),
  'package.expiring': (d, c) => ({
    subject: 'Your package expires soon',
    body: `Hello,\n\n${text(d.packageName, 'The package')} for ${text(d.riderName, 'your rider')} expires on ${day(d.validUntil, c)}, with ${text(d.balance)} class${Number(d.balance) === 1 ? '' : 'es'} left. Unused classes are lost after that.`,
  }),
  'document.expiring': (d, c) => ({
    subject: `A document expires soon: ${text(d.documentKind)}`,
    body: `Hello,\n\nThe ${text(d.documentKind)} for ${text(d.riderName, 'your rider')} expires on ${day(d.expiresAt, c)}. Please bring or upload a new one so bookings are not blocked.`,
  }),
  'incident.escalated': (d) => ({
    subject: `${text(d.severity)} incident reported`,
    body: `A ${text(d.severity)} incident has been reported and needs management review.\n\nReference: ${text(d.reference)}. Open the portal to see the details.`,
  }),
  'assessment.decided': (d) => ({
    subject: `Assessment result for ${text(d.riderName, 'your rider')}`,
    body: `Hello,\n\n${text(d.riderName, 'Your rider')}'s assessment has been reviewed: ${text(d.outcome)}.${d.newLevel ? `\n\nThe new level is ${text(d.newLevel)}.` : ''}`,
  }),
};

const TEMPLATES: Record<Locale, Record<NotifyEvent, Template>> = { en: EN, ar: EN };

export function render(event: NotifyEvent, data: NotifyData, ctx: RenderContext): Rendered {
  return TEMPLATES[ctx.locale][event](data, ctx);
}

/** The words a branch may use in its own wording. Anything else in braces is left as typed. */
export const PLACEHOLDERS = ['riderName', 'title', 'when', 'arena', 'amount', 'reason'] as const;

export function fill(t: { subject: string; body: string }, d: NotifyData, ctx: RenderContext): Rendered {
  const values: Record<string, string> = {
    riderName: text(d.riderName, 'Your rider'), title: text(d.title), when: d.startsAt ? when(d.startsAt, ctx) : '', arena: text(d.arena),
    amount: d.amountMinor === undefined || d.amountMinor === null ? '' : money(d.amountMinor, ctx), reason: text(d.reason),
  };
  const put = (s: string) => s.replace(/\{(\w+)\}/g, (all, k: string) => (Object.hasOwn(values, k) ? values[k] : all));
  return { subject: put(t.subject), body: put(t.body) };
}
