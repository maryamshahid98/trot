/** Every fixed word the app depends on lives here, so no screen types them by hand. */
export const ROLE = {
  CUSTOMER: 'customer',
  COACH: 'coach',
  STABLE_HAND: 'stable_hand',
  RECEPTION: 'reception',
  MANAGER: 'manager',
  OWNER: 'owner',
  DIRECTOR: 'director',
  FINANCE: 'finance',
  SCHEDULER: 'scheduler',
  AUDITOR: 'auditor',
} as const;
export type Role = (typeof ROLE)[keyof typeof ROLE];

export const STAFF_ROLES: readonly Role[] = [ROLE.COACH, ROLE.STABLE_HAND, ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER, ROLE.DIRECTOR, ROLE.FINANCE, ROLE.SCHEDULER, ROLE.AUDITOR];
const FRONT: readonly Role[] = [ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER];
const MANAGERS: readonly Role[] = [ROLE.MANAGER, ROLE.OWNER];
const ALL_STAFF = STAFF_ROLES;

export const THEME = { LIGHT: 'light', DARK: 'dark', SYSTEM: 'system' } as const;
export type Theme = (typeof THEME)[keyof typeof THEME];
/** Codes are sent by email only: no SMS service is set up, so customers are not offered a phone number. */
export const isEmail = (s: string): boolean => /^\S+@\S+\.\S+$/.test(s.trim());
/** Arabic is hidden until its translation covers every screen. The translation files are kept. */
export const ARABIC_ENABLED: boolean = false;
/** Screens the club's sheet does not ask for. They are only hidden: their data and rules are kept, and each can be switched back on here. */
export const SHOW: Record<
  'waitlist' | 'incidents' | 'progress' | 'messages' | 'horseCare'
  | 'waivers' | 'activityLog' | 'bookingRules' | 'documents' | 'riderDetails' | 'riderLimits' | 'staffLeave' | 'qualifications' | 'horseWorkload' | 'rideExtras' | 'packageLevels' | 'rideLevels' | 'onePerRider' | 'extraRoles' | 'slotsScreen',
  boolean
> = {
  waitlist: false, incidents: false, progress: false, messages: false, horseCare: false,
  waivers: false, activityLog: false, bookingRules: false,
  documents: false,
  riderDetails: false, // medical notes, allergies, height, riding experience, preferences, restrictions
  riderLimits: false, // the "pending review", "restricted" and "suspended" statuses
  staffLeave: false, qualifications: false, horseWorkload: false,
  rideExtras: false, // needs its own package, booking cut-off, free cancellation hours
  packageLevels: false,
  onePerRider: false, // a ride type a rider may take only once
  extraRoles: false, // staff roles other than manager and coach (the owner is not given out from the screen)
  slotsScreen: false, // the week grid of booked times; bookings are seen on Bookings and made from the rider
  rideLevels: false, // a ride type's own skill level: an arena ride takes the arena's, an outdoor ride is open to all levels
};
export const LOCALE = { EN: 'en', AR: 'ar' } as const;
export type Locale = (typeof LOCALE)[keyof typeof LOCALE];

export const STORAGE = { THEME: 'saddlio.theme', LOCALE: 'saddlio.locale', BRANCH: 'saddlio.branch', ACTIVITY: 'saddlio.activity', IDLE_NOTICE: 'saddlio.idle-notice' } as const;
/** Minutes without any activity (in any tab) before the portal signs the person out. The server enforces the same limit. */
export const IDLE_MINUTES = 30;
/** Tells the API this is the website, so the refresh token travels only in a cookie that scripts cannot read. */
export const CLIENT_HEADER = { name: 'X-Saddlio-Client', value: 'web' } as const;
export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';
export const SIGNIN_PHOTO = '/images/signin-horse.jpg';
export const HTTP = { UNAUTHORIZED: 401 } as const;

export const PATH = {
  LOGIN: '/login',
  SECURITY: '/security',
  DASHBOARD: '/',
  CALENDAR: '/calendar',
  ATTENDANCE: '/attendance',
  BOOKINGS: '/bookings',
  PEOPLE: '/people',
  HORSES: '/horses',
  STAFF: '/staff',
  MONEY: '/money',
  PROGRESS: '/progress',
  COMMS: '/comms',
  REPORTS: '/reports',
  ADMIN: '/admin',
  ARENAS: '/setup',
  OFFERS: '/offers',
} as const;

/** The menu. `roles` says who sees each item, and `needs` what the server must let them read; the API still checks every request. */
export const NAV = [
  { group: 'Today', key: 'dashboard', path: PATH.DASHBOARD, icon: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z', roles: ALL_STAFF, needs: 'GET /schedule' },
  { group: 'Set up the club', key: 'arenas', path: PATH.ARENAS, icon: 'M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8', roles: MANAGERS, needs: 'GET /arenas' },
  { group: 'Set up the club', key: 'offers', path: PATH.OFFERS, icon: 'M20 12l-8 8-9-9V4h7zM7.5 7.5h.01', roles: FRONT, needs: 'GET /package-types' },
  { group: 'Set up the club', key: 'horses', path: PATH.HORSES, icon: 'M4 20V9l4-5 3 3h4l5 5v8', roles: ALL_STAFF, needs: 'GET /horses' },
  { group: 'Run the club', key: 'calendar', path: PATH.CALENDAR, icon: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M8 3v4M16 3v4', roles: ALL_STAFF, needs: 'GET /schedule' },
  { group: 'Run the club', key: 'attendance', path: PATH.ATTENDANCE, icon: 'M9 12l2 2 4-4M5 4h14v16H5z', roles: [ROLE.COACH, ...MANAGERS], needs: 'GET /bookings' },
  { group: 'Run the club', key: 'people', path: PATH.PEOPLE, icon: 'M2 20a7 7 0 0 1 14 0M18 20a6 6 0 0 0-3-5M16 4.5a3.5 3.5 0 0 1 0 7M9 4.5a3.5 3.5 0 1 0 0 7', roles: FRONT, needs: 'GET /riders' },
  { group: 'Run the club', key: 'bookings', path: PATH.BOOKINGS, icon: 'M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z', roles: FRONT, needs: 'GET /bookings/register' },
  { group: 'Run the club', key: 'staff', path: PATH.STAFF, icon: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0', roles: ALL_STAFF, needs: 'GET /staff-leave' },
  { group: 'Money', key: 'money', path: PATH.MONEY, icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v10M9.5 9.5h4a1.5 1.5 0 0 1 0 3h-3a1.5 1.5 0 0 0 0 3h4', roles: FRONT, needs: 'GET /receipts' },
  { group: 'Follow up', key: 'progress', path: PATH.PROGRESS, icon: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z', roles: [ROLE.COACH, ...MANAGERS], needs: 'GET /assessments' },
  { group: 'Follow up', key: 'comms', path: PATH.COMMS, icon: 'M6 17V11a6 6 0 0 1 12 0v6l2 2H4zM10 21h4', roles: MANAGERS, needs: 'GET /notifications' },
  { group: 'Follow up', key: 'reports', path: PATH.REPORTS, icon: 'M4 20V10M10 20V4M16 20v-7M22 20H2', roles: MANAGERS, needs: 'GET /reports/revenue' },
  { group: 'Settings', key: 'admin', path: PATH.ADMIN, icon: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3', roles: MANAGERS, needs: 'GET /organisation' },
  { group: 'Settings', key: 'security', path: PATH.SECURITY, icon: 'M12 3l8 3v6c0 4.5-3.2 8.2-8 9-4.8-.8-8-4.5-8-9V6zM9 12l2 2 4-4', roles: ALL_STAFF, needs: 'GET /auth/mfa' },
] as const;
export type NavKey = (typeof NAV)[number]['key'];

// ---------- values the API accepts (kept in step with apps/api/src/config/constants.ts) ----------
export const LEVELS = ['beginner', 'intermediate', 'advanced'] as const;
export const CLASS_FORMATS = ['private', 'semi_private', 'group', 'trial', 'camp', 'assessment', 'open_riding'] as const;
export const PAY_WITH = { PACKAGE: 'package', OFFICE: 'office' } as const;
export const PAYMENT_METHODS = ['cash', 'card_at_desk', 'bank_transfer'] as const;
/** What the office takes today. Older receipts may still show another method. */
export const OFFICE_METHODS = ['cash', 'card_at_desk'] as const;
export const CANCEL_CAUSES = ['customer', 'club', 'weather'] as const;
export const ADJUSTMENT_KINDS = ['refund', 'credit', 'write_off', 'correction'] as const;
export const BOOKING_STATUS = { PENDING_OFFICE_PAYMENT: 'pending_office_payment', CONFIRMED: 'confirmed', CHECKED_IN: 'checked_in', COMPLETED: 'completed', CANCELLED: 'cancelled', NO_SHOW: 'no_show' } as const;
export const OCCURRENCE_STATUS = { DRAFT: 'draft', PUBLISHED: 'published', IN_PROGRESS: 'in_progress', COMPLETED: 'completed', CANCELLED: 'cancelled' } as const;
export const RIDER_STATUSES: readonly string[] = SHOW.riderLimits ? ['active', 'restricted', 'suspended', 'inactive'] : ['active', 'inactive'];
export const RIDER_FILTER_STATUSES = ['draft', 'pending_review', 'active', 'restricted', 'suspended', 'inactive', 'archived'] as const;
export const HORSE_STATUSES = ['available', 'resting', 'reserved', 'under_training', 'medical_hold', 'injured', 'retired', 'deceased'] as const;
export const DOC_KINDS = ['medical_form', 'waiver', 'photo_permission', 'id_document'] as const;
export const PACKAGE_STATUSES_SETTABLE = ['active', 'frozen', 'cancelled'] as const;
export const ASSIGNABLE_ROLES: readonly string[] = SHOW.extraRoles ? ['coach', 'stable_hand', 'reception', 'manager', 'scheduler', 'finance', 'auditor', 'director'] : ['coach', 'manager'];
/** Who may manage whom: only people ranked below you, and only roles below your own (kept in step with ROLE_RANK in the API). */
export const ROLE_RANK: Record<string, number> = { customer: 0, coach: 1, stable_hand: 1, reception: 1, finance: 1, scheduler: 1, auditor: 1, manager: 2, director: 2.5, owner: 3 };
/** Titles the server refuses a rider's medical details and documents, and a rider's money (kept in step with apps/api/src/auth/titles.ts). */
export const NO_MEDICAL_TITLES: readonly string[] = ['finance', 'scheduler', 'auditor'];
export const NO_RIDER_MONEY_TITLES: readonly string[] = ['scheduler'];
/** The screens a limited title sees. Ordinary roles follow each menu item's own list. */
export const TITLE_SCREENS: Record<string, readonly string[]> = {
  scheduler: ['dashboard', 'calendar', 'bookings', 'people', 'horses', 'staff', 'security'],
  finance: ['dashboard', 'calendar', 'bookings', 'people', 'offers', 'money', 'reports', 'security'],
};
const HIDDEN_MENU: readonly string[] = [...(SHOW.progress ? [] : ['progress']), ...(SHOW.messages ? [] : ['comms']), ...(SHOW.slotsScreen ? [] : ['calendar'])];
/** What a signed-in person may see in the menu. */
export const menuFor = (role: string, title: string | undefined, can: (request: string) => boolean) => {
  // A limited title has its own list of screens; everyone else follows each menu item's roles.
  const own = title ? TITLE_SCREENS[title] : undefined;
  // Without leave requests, the Staff screen has nothing for someone who may not see the accounts.
  const empty = (key: string) => key === 'staff' && !SHOW.staffLeave && !can('GET /accounts');
  return NAV.filter((n) => !HIDDEN_MENU.includes(n.key) && !empty(n.key) && (own ? own.includes(n.key) : (n.roles as readonly string[]).includes(role)) && can(n.needs));
};
export const ACCOUNT_STATUSES_SETTABLE = ['active', 'locked'] as const;
export const INCIDENT_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export const INCIDENT_STATUSES = ['open', 'under_review', 'action_in_progress', 'pending_closure', 'closed', 'reopened'] as const;
export const INCIDENT_TRANSITIONS: Record<string, readonly string[]> = {
  open: ['under_review'], under_review: ['action_in_progress', 'pending_closure'], action_in_progress: ['pending_closure'],
  pending_closure: ['closed', 'action_in_progress'], closed: ['reopened'], reopened: ['under_review'],
};
export const CANCEL_CAUSES_CLASS = ['club', 'weather'] as const;
export const HORSE_SELECTION_MODES = ['staff_assigns', 'customer_chooses_with_approval'] as const;
export const POLICY_NUMBERS = [
  'freeCancelHoursBefore', 'officeHoldMinutes', 'maxUnpaidSessions', 'waitlistOfferMinutes', 'guardianRequiredUnderAge',
  'horseMaxSessionsPerDay', 'horseMaxSessionsPerWeek', 'horseMinRestBetweenMinutes', 'adjustmentManagerThresholdMinor',
] as const;
export const POLICY_FLAGS = ['lateCancelConsumesClass', 'noShowConsumesClass', 'allowManagerUnpaidConfirmation', 'requireMedicalForm', 'requireWaiver'] as const;
export const OWNER_ONLY_POLICY = ['adjustmentManagerThresholdMinor', 'allowManagerUnpaidConfirmation'] as const;
/** Staff roles that may schedule, take payments and manage riders. */
export const FRONT_DESK: readonly Role[] = [ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER];
export const MANAGER_ROLES: readonly Role[] = [ROLE.MANAGER, ROLE.OWNER];
export const RUNNER_ROLES: readonly Role[] = [ROLE.COACH, ...FRONT_DESK];
export const HORSE_TEAM: readonly Role[] = [ROLE.STABLE_HAND, ...MANAGER_ROLES];
