/** All words the person sees. Arabic is added as ar.ts with the same keys, and nothing else has to change. */
export const en = {
  appName: 'Saddlio',
  nav: {
    dashboard: 'Dashboard', calendar: 'Slots', attendance: 'Attendance', bookings: 'Bookings', people: 'Riders', horses: 'Horses DB',
    staff: 'Staff', arenas: 'Arena Setup', offers: 'Ride Types and Packages', money: 'Payments', progress: 'Rider progress', comms: 'Communications', reports: 'Reports', admin: 'Equestrian Setup', security: 'Account security',
  },
  login: {
    title: 'Sign in', subtitle: 'For riders, parents and club staff', identifier: 'Email', password: 'Password',
    submit: 'Sign in', working: 'Signing in…', staffOnly: 'This portal is for club staff. Please use the Saddlio app.',
    failed: 'Sign-in failed. Check your details and try again.', tooMany: 'Too many attempts. Wait a minute and try again.',
    offline: 'Cannot reach the server. Check that the API is running.',
    codeTitle: 'Enter your code', codeHelp: 'Open your authenticator app and enter the 6-digit code for Saddlio.', code: 'Code', useRecovery: 'Lost your phone? Use a recovery code', useApp: 'Use the app code instead',
    recoveryCode: 'Recovery code', verify: 'Continue', codeFailed: 'That code is not right. Try the newest code, or use a recovery code.', expired: 'That took too long. Please sign in again.', back: 'Start again',
  },
  shell: {
    search: 'Search riders by name', searchLabel: 'Search riders', menu: 'Menu', skip: 'Skip to content', branch: 'Branch', signOut: 'Sign out', theme: 'Change theme',
    language: 'Language', loading: 'Loading…', screenFailed: 'This screen could not be loaded.', crashed: 'Something went wrong on this screen. Reloading usually fixes it.', reload: 'Reload',
  },
  page: { comingSoon: 'This screen is built next.', welcome: 'Welcome', signedInAs: 'Signed in as' },
  roles: { director: 'Club director', finance: 'Finance officer', scheduler: 'Scheduler', auditor: 'Auditor', customer: 'Customer', coach: 'Coach', stable_hand: 'Stable manager', reception: 'Reception', manager: 'Manager', owner: 'Owner' },
  errors: { generic: 'Something went wrong. Please try again.', session: 'Your session ended. Please sign in again.' },
} as const;

type Words<T> = { [K in keyof T]: T[K] extends string ? string : Words<T[K]> };
export type Messages = Words<typeof en>;
