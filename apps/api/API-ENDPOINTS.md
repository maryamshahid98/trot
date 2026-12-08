| Method | Path | Access | Flags | Module |
|---|---|---|---|---|
| GET | /accounts | ...MANAGERS |  | admin |
| POST | /accounts | ...MANAGERS |  | admin |
| GET | /accounts/customers | ROLE.RECEPTION, ...MANAGERS |  | admin |
| POST | /accounts/customers | ROLE.RECEPTION, ...MANAGERS |  | admin |
| GET | /accounts/:id | ...MANAGERS |  | admin |
| PATCH | /accounts/:id | ...MANAGERS |  | admin |
| POST | /accounts/:id/role | ...MANAGERS |  | admin |
| POST | /accounts/:id/status | ...MANAGERS |  | admin |
| POST | /accounts/:id/unlock | ...MANAGERS |  | admin |
| POST | /accounts/:id/mfa/reset | ...MANAGERS |  | admin |
| POST | /accounts/:id/reset-password | ...MANAGERS |  | admin |
| PUT | /accounts/:id/branches | ...MANAGERS |  | admin |
| GET | /organisation | ...STAFF |  | admin |
| PATCH | /organisation | ...MANAGERS |  | admin |
| GET | /branches | any signed-in |  | admin |
| POST | /branches | ROLE.OWNER |  | admin |
| GET | /branches/:id | any signed-in |  | admin |
| PATCH | /branches/:id | ...MANAGERS |  | admin |
| GET | /branches/:id/policy | ...STAFF |  | admin |
| PATCH | /branches/:id/policy | ...MANAGERS |  | admin |
| GET | /skill-levels | ROLE.CUSTOMER, ...STAFF |  | admin |
| PUT | /skill-levels | ...MANAGERS |  | admin |
| GET | /arenas | ...STAFF |  | admin |
| POST | /arenas | ...MANAGERS |  | admin |
| PATCH | /arenas/:id | ...MANAGERS |  | admin |
| DELETE | /arenas/:id | ...MANAGERS |  | admin |
| GET | /arenas/:id/closures | ...STAFF |  | admin |
| POST | /arenas/:id/closures | ...MANAGERS |  | admin |
| DELETE | /arenas/:id/closures/:closureId | ...MANAGERS |  | admin |
| GET | /staff-leave | ...STAFF |  | admin |
| POST | /staff-leave | ...STAFF |  | admin |
| POST | /staff-leave/:id/decision | ...MANAGERS |  | admin |
| DELETE | /staff-leave/:id | ...STAFF |  | admin |
| GET | /staff | ROLE.RECEPTION, ...MANAGERS |  | admin |
| GET | /staff/:id/profile | ...STAFF |  | admin |
| PUT | /staff/:id/profile | ...MANAGERS |  | admin |
| GET | /skills | ...STAFF |  | assessments |
| POST | /skills | ...MANAGERS |  | assessments |
| PATCH | /skills/:id | ...MANAGERS |  | assessments |
| GET | /assessments | ...STAFF |  | assessments |
| POST | /assessments | ...ASSESSORS |  | assessments |
| GET | /assessments/:id | ...STAFF |  | assessments |
| PUT | /assessments/:id | ...ASSESSORS |  | assessments |
| POST | /assessments/:id/submit | ...ASSESSORS |  | assessments |
| POST | /assessments/:id/decision | ...MANAGERS |  | assessments |
| GET | /riders/:id/progress | ...STAFF, ROLE.CUSTOMER |  | assessments |
| POST | /auth/login | PUBLIC |  | auth |
| POST | /auth/refresh | PUBLIC |  | auth |
| POST | /auth/logout | PUBLIC |  | auth |
| GET | /auth/options | PUBLIC |  | auth |
| POST | /auth/register | PUBLIC |  | auth |
| POST | /auth/google | PUBLIC |  | auth |
| POST | /auth/forgot | PUBLIC |  | auth |
| POST | /auth/reset | PUBLIC |  | auth |
| POST | /auth/mfa/verify | PUBLIC |  | auth |
| GET | /auth/mfa | any signed-in | noMFA | auth |
| POST | /auth/mfa/setup | any signed-in | noMFA | auth |
| POST | /auth/mfa/enable | any signed-in | noMFA | auth |
| POST | /auth/mfa/disable | any signed-in |  | auth |
| POST | /auth/mfa/recovery-codes | any signed-in |  | auth |
| GET | /auth/me | any signed-in | noMFA | auth |
| GET | /auth/permissions | any signed-in | noMFA | auth |
| POST | /auth/change-password | any signed-in |  | auth |
| GET | /bookings/reviews | ...STAFF |  | bookings |
| POST | /bookings/:id/review | ...STAFF |  | bookings |
| POST | /bookings/series/preview | ...FAMILY_AND_STAFF | selfService | bookings |
| POST | /bookings/series | ...FAMILY_AND_STAFF | selfService | bookings |
| GET | /bookings/calendar.ics | ...FAMILY_AND_STAFF |  | bookings |
| POST | /bookings | ...FAMILY_AND_STAFF | selfService | bookings |
| POST | /bookings/:id/cancel | ...FAMILY_AND_STAFF |  | bookings |
| POST | /bookings/:id/reschedule/preview | ...FAMILY_AND_STAFF |  | bookings |
| POST | /bookings/:id/reschedule | ...FAMILY_AND_STAFF |  | bookings |
| GET | /bookings/series/:seriesId | ...FAMILY_AND_STAFF |  | bookings |
| GET | /bookings/:id/cancel-preview | ...STAFF |  | bookings |
| POST | /bookings/:id/check-in | ...RUNNERS |  | bookings |
| PUT | /bookings/:id/record | ...RUNNERS |  | bookings |
| POST | /bookings/:id/attendance | ...RUNNERS |  | bookings |
| POST | /bookings/:id/mark | ...RUNNERS |  | bookings |
| POST | /bookings/:id/no-show | ...RUNNERS |  | bookings |
| GET | /bookings/mine | ROLE.CUSTOMER |  | bookings |
| GET | /bookings/register | ...STAFF |  | bookings |
| GET | /bookings | ...RUNNERS |  | bookings |
| POST | /waitlist/:id/accept | ...FAMILY_AND_STAFF | selfService | bookings |
| POST | /waitlist/:id/leave | ...FAMILY_AND_STAFF |  | bookings |
| POST | /schedule/:id/complete | ...RUNNERS |  | bookings |
| POST | /schedule/:id/cancel | ROLE.MANAGER, ROLE.OWNER |  | bookings |
| POST | /schedule/series/:seriesId/cancel | ROLE.MANAGER, ROLE.OWNER |  | bookings |
| POST | /schedule/:id/waitlist/refresh | ...STAFF |  | bookings |
| GET | /health | PUBLIC |  | health |
| GET | /horse-levels | ...HORSE_READERS |  | horses |
| PUT | /horse-levels/:level | ...MANAGERS |  | horses |
| GET | /horses/free | ROLE.RECEPTION, ...MANAGERS |  | horses |
| GET | /horses/:id/upcoming | ...PLANNERS |  | horses |
| POST | /horses/:id/replace-all | ...PLANNERS |  | horses |
| GET | /horses | ...HORSE_READERS |  | horses |
| POST | /horses | ...MANAGERS |  | horses |
| GET | /horses/:id | ...HORSE_READERS |  | horses |
| PATCH | /horses/:id | ...MANAGERS |  | horses |
| POST | /horses/:id/status | ...STABLE_TEAM |  | horses |
| GET | /horses/:id/record | ...HORSE_READERS |  | horses |
| POST | /horses/:id/care | ...STABLE_TEAM |  | horses |
| GET | /horses/:id/workload | ...HORSE_READERS |  | horses |
| GET | /schedule/:id/horses | ...HORSE_READERS |  | horses |
| GET | /schedule/:id/horses/suggestions | ...PLANNERS |  | horses |
| POST | /schedule/:id/horses | ...PLANNERS |  | horses |
| POST | /schedule/:id/horses/:assignmentId/replace | ...PLANNERS |  | horses |
| DELETE | /schedule/:id/horses/:assignmentId | ...PLANNERS |  | horses |
| POST | /incidents | ...STAFF |  | incidents |
| GET | /incidents | ...STAFF |  | incidents |
| GET | /incidents/:id | ...STAFF |  | incidents |
| GET | /incidents/:id/detail | ...STAFF |  | incidents |
| PATCH | /incidents/:id | ROLE.RECEPTION, ...MANAGERS |  | incidents |
| POST | /incidents/:id/actions | ...MANAGERS |  | incidents |
| POST | /incidents/:id/actions/:actionId/done | ...MANAGERS |  | incidents |
| PUT | /incidents/:id/file | ...STAFF |  | incidents |
| GET | /incidents/:id/files/:fileId | ...STAFF |  | incidents |
| GET | /incidents/:id/history | ...STAFF |  | incidents |
| POST | /incidents/:id/status | ...MANAGERS |  | incidents |
| GET | /internal/jobs | PUBLIC |  | cron |
| POST | /jobs/expiry | ROLE.MANAGER, ROLE.OWNER |  | jobs |
| GET | /notifications | ...MANAGERS |  | notifications |
| POST | /notifications/dispatch | ...MANAGERS |  | notifications |
| GET | /notifications/templates | ...MANAGERS |  | notifications |
| PUT | /notifications/templates | ...MANAGERS |  | notifications |
| GET | /notifications/customers/:id/preferences | ROLE.RECEPTION, ...MANAGERS |  | notifications |
| PUT | /notifications/customers/:id/preferences | ROLE.RECEPTION, ...MANAGERS |  | notifications |
| GET | /notifications/preferences | any signed-in |  | notifications |
| PUT | /notifications/preferences | any signed-in |  | notifications |
| POST | /notifications/:id/retry | ...MANAGERS |  | notifications |
| GET | /invoices | ...STAFF |  | invoices |
| GET | /invoices/mine | ROLE.CUSTOMER |  | invoices |
| GET | /invoices/:id | ...STAFF, ROLE.CUSTOMER |  | invoices |
| GET | /riders/:id/account | ...STAFF, ROLE.CUSTOMER |  | invoices |
| GET | /package-types | ...FAMILY_AND_STAFF |  | payments |
| POST | /package-types | ...MANAGERS |  | payments |
| PATCH | /package-types/:id | ...MANAGERS |  | payments |
| GET | /riders/:id/packages | ...FAMILY_AND_STAFF |  | payments |
| POST | /riders/:id/packages | ...STAFF |  | payments |
| POST | /packages/:id/payment | ...STAFF |  | payments |
| GET | /packages/:id/ledger | ...FAMILY_AND_STAFF |  | payments |
| POST | /packages/:id/adjust | ...MANAGERS |  | payments |
| POST | /packages/:id/status | ...MANAGERS |  | payments |
| POST | /bookings/:id/payment | ...STAFF |  | payments |
| GET | /bookings/money-due | ...STAFF |  | payments |
| POST | /bookings/:id/no-refund | ...STAFF |  | payments |
| POST | /booking-series/:id/payment | ...STAFF |  | payments |
| POST | /bookings/:id/confirm-unpaid | ...STAFF |  | payments |
| GET | /receipts/mine | ROLE.CUSTOMER |  | payments |
| GET | /receipts | ...STAFF |  | payments |
| GET | /receipts/:id | ...FAMILY_AND_STAFF |  | payments |
| POST | /adjustments/:id/approve | ...MANAGERS |  | payments |
| POST | /receipts/:id/adjustments | ...STAFF |  | payments |
| GET | /reports/revenue | ...MANAGERS |  | reports |
| GET | /reports/attendance | ...MANAGERS |  | reports |
| GET | /reports/utilisation | ...MANAGERS |  | reports |
| GET | /reports/rides | ...MANAGERS |  | reports |
| GET | /reports/unpaid | ...MANAGERS |  | reports |
| GET | /reports/table/:name | ROLE.COACH, ROLE.STABLE_HAND, ROLE.RECEPTION, ...MANAGERS |  | reports |
| GET | /audit-log | ...MANAGERS |  | reports |
| POST | /riders | ...FAMILY_AND_STAFF | selfService | riders |
| POST | /riders/families | ...STAFF |  | riders |
| POST | /riders/:id/login | ...STAFF |  | riders |
| POST | /riders/:id/login-email | ...STAFF |  | riders |
| PATCH | /riders/:id/account | ...STAFF |  | riders |
| GET | /riders/mine | ROLE.CUSTOMER |  | riders |
| GET | /riders | ROLE.COACH, ...STAFF |  | riders |
| GET | /riders/directory | ...STAFF |  | riders |
| GET | /riders/:id/history | ...FAMILY_AND_STAFF |  | riders |
| GET | /riders/:id | ...FAMILY_AND_STAFF |  | riders |
| PATCH | /riders/:id | ...FAMILY_AND_STAFF |  | riders |
| POST | /riders/:id/level | ROLE.MANAGER, ROLE.OWNER |  | riders |
| POST | /riders/:id/status | ...STAFF |  | riders |
| GET | /riders/:id/guardians | ...STAFF |  | riders |
| POST | /riders/:id/guardians | ...STAFF |  | riders |
| PATCH | /riders/:id/guardians/:accountId | ...STAFF |  | riders |
| DELETE | /riders/:id/guardians/:accountId | ...STAFF |  | riders |
| GET | /riders/:id/documents | ...FAMILY_AND_STAFF |  | riders |
| POST | /riders/:id/documents | ...FAMILY_AND_STAFF |  | riders |
| PUT | /documents/:id/file | ...FAMILY_AND_STAFF |  | riders |
| GET | /documents/:id/file | ...FAMILY_AND_STAFF |  | riders |
| POST | /documents/:id/verify | ...STAFF |  | riders |
| POST | /documents/:id/reject | ...STAFF |  | riders |
| GET | /waiver-versions | ...FAMILY_AND_STAFF |  | riders |
| POST | /waiver-versions | ROLE.MANAGER, ROLE.OWNER |  | riders |
| GET | /slots | ...READERS |  | rides |
| GET | /availability | ...READERS |  | rides |
| POST | /slots | ...SCHEDULERS |  | rides |
| POST | /slots/bookings | ROLE.CUSTOMER, ...SCHEDULERS |  | rides |
| POST | /slots/:id/bookings | ROLE.CUSTOMER, ...SCHEDULERS |  | rides |
| POST | /arenas/:id/slot-schedule | ROLE.MANAGER, ROLE.OWNER |  | rides |
| POST | /ride-types/:id/slot-schedule | ROLE.MANAGER, ROLE.OWNER |  | rides |
| PATCH | /slots/:id | ...SCHEDULERS |  | rides |
| POST | /slots/:id/cancel | ROLE.MANAGER, ROLE.OWNER |  | rides |
| POST | /slots/:id/moves | ROLE.CUSTOMER, ...SCHEDULERS |  | rides |
| DELETE | /slots/:id | ...SCHEDULERS |  | rides |
| GET | /ride-types | ...READERS |  | rides |
| POST | /ride-types | ...MANAGERS |  | rides |
| GET | /ride-types/:id | ...READERS |  | rides |
| PATCH | /ride-types/:id | ...MANAGERS |  | rides |
| POST | /schedule/generate | ...SCHEDULERS |  | rides |
| POST | /schedule/session | ...SCHEDULERS |  | rides |
| POST | /rides | ...SCHEDULERS |  | rides |
| GET | /schedule | any signed-in |  | schedule |
| GET | /schedule/availability | ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER |  | schedule |
| POST | /schedule | ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER |  | schedule |
| PATCH | /schedule/:id | ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER |  | schedule |
| POST | /schedule/:id/publish | ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER |  | schedule |
| POST | /schedule/series | ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER |  | schedule |
