// Plain data types shared by the rules engine. No framework, no database.
// All instants are epoch milliseconds in UTC. Branch time zones are applied at the edges (API/UI), never here.

export type Id = string;

/** The three usual levels, then spare ones a club can name. Each is harder than the one before. */
export type Level = "beginner" | "intermediate" | "advanced" | `level_${4 | 5 | 6 | 7 | 8 | 9 | 10}`;
export const LEVEL_ORDER: Record<Level, number> = { beginner: 0, intermediate: 1, advanced: 2, level_4: 3, level_5: 4, level_6: 5, level_7: 6, level_8: 7, level_9: 8, level_10: 9 };

export type RiderStatus = "draft" | "pending_review" | "active" | "restricted" | "suspended" | "inactive" | "archived";

export interface Rider {
  id: Id;
  status: RiderStatus;
  level: Level;
  dateOfBirth: number; // epoch ms
  guardianId?: Id;
  medicalFormExpiresAt?: number; // undefined = never provided
  waiverSignedAt?: number;
  weightKg?: number;
  /** False when nobody is recorded to call in an emergency. A minor may not book without one (BR-001). */
  hasEmergencyContact?: boolean;
}

export type OccurrenceStatus = "draft" | "published" | "in_progress" | "completed" | "cancelled";

export interface Occurrence {
  id: Id;
  startsAt: number;
  endsAt: number;
  capacity: number;
  arenaId: Id;
  coachId: Id;
  minLevel: Level;
  /** The levels of the arena it is held in. Left out or empty (outdoor rides), the arena sets no limit. */
  arenaLevels?: readonly Level[] | null;
  status: OccurrenceStatus;
  format: "private" | "semi_private" | "group" | "trial" | "camp" | "assessment" | "open_riding" | "ride";
  priceMinor: number; // minor units (fils)
  /** Rides only: the youngest age, in whole years, on the day of the ride. Copied from the ride type when the ride is scheduled. */
  minAgeYears?: number;
  /** Further limits copied from the class or ride type; null or undefined means none. */
  maxAgeYears?: number | null;
  maxRiderWeightKg?: number | null;
  /** Booking closes this many hours before the start. */
  bookUntilHours?: number | null;
  /** A one-off Trial or Single Class: paid by itself, never from a package. */
  singleVisit?: boolean;
  /** A trial ride: one per rider, before choosing a package. */
  isTrial?: boolean;
}

export type BookingStatus =
  | "pending_office_payment"
  | "confirmed"
  | "checked_in"
  | "completed"
  | "cancelled"
  | "no_show";

export type PayWith = "package" | "office";

export interface Booking {
  id: Id;
  riderId: Id;
  occurrenceId: Id;
  status: BookingStatus;
  payWith: PayWith;
  packageId?: Id;
  createdAt: number;
  /** When an unpaid place is released. Missing means the club's usual office hold, counted from when it was booked. */
  holdExpiresAt?: number;
}

export interface Horse {
  id: Id;
  status: "available" | "resting" | "reserved" | "under_training" | "medical_hold" | "injured" | "retired" | "deceased";
  /** The levels of rider this horse can carry. */
  suitableLevels: Level[];
  /** The levels the horse itself works at, for matching it to an arena. Left out, the riders' levels above are used. */
  levels?: Level[];
  /** The types of ride this horse is approved for (beach, desert). Empty or left out means any ride. */
  rideTypeIds?: Id[];
  /** Safety limits; undefined means none recorded. */
  maxRiderWeightKg?: number;
  minRiderAge?: number;
  /** Kinds of work this horse does; empty or undefined means any. */
  formats?: string[];
  /** This horse's own workload limits, used instead of the club's when set. */
  maxSessionsPerDay?: number;
  maxSessionsPerWeek?: number;
}

export interface HorseAssignment {
  horseId: Id;
  occurrenceId: Id;
  startsAt: number;
  endsAt: number;
}

export type LedgerReason = "purchase" | "use" | "return" | "adjustment" | "expiry";
export interface LedgerEntry {
  id: Id;
  packageId: Id;
  delta: number; // classes; negative = used
  reason: LedgerReason;
  /** Idempotency key: the same key can only ever be applied once per package. */
  refKey: string;
  at: number;
  by: string; // "system" or a user id
  note?: string;
}

export interface Blackout {
  id: Id;
  kind: "arena_closure" | "coach_unavailable";
  targetId: Id; // arena id or coach id
  from: number;
  to: number;
}

export type Reason = { code: string; message: string };
