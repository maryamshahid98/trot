export interface Occurrence {
  /** Places on offer once the arena and the assigned horses are counted. */
  places?: number;
  id: string; title: string; format: string; minLevel: string; status: string; capacity: number; priceMinor: number;
  arenaId: string; arenaName: string; coachId: string; coachName: string; rideTypeId: string | null; minAgeYears: number | null;
  startsAt: string; endsAt: string; seriesId?: string | null; slotId?: string | null; booked: number; horses: string | null;
  riders?: string[] | null;
}
export interface Rider { id: string; fullName: string; dateOfBirth: string; level: string; status: string; isWalkIn: boolean; createdAt: string }
export interface DirectoryRider {
  id: string; fullName: string; dateOfBirth: string; years: number; level: string; status: string; isWalkIn: boolean; isParent: boolean;
  phone: string | null; email: string | null; login: boolean;
}
export interface Family { key: string; parent: { name: string; phone: string | null; email: string | null; loginAllowed: boolean; wards: number } | null; riders: DirectoryRider[] }
export interface RiderDetail extends Rider {
  branchId: string; accountId: string | null; loginAllowed?: boolean | null; loginEmail?: string | null; medicalNotes: string | null; allergies: string | null;
  emergencyContact: { name: string; phone: string; relationship?: string } | null;
  heightCm: number | null; weightKg: number | null; ridingExperience: string | null; preferences: string | null; restrictions: string | null; phone: string | null; email: string | null;
  restrictedFrom: string | null; restrictedUntil: string | null;
}
export interface RosterBooking {
  seriesId: string | null;
  inReview?: boolean;
  payAtSession?: boolean; number: string; attendance: string | null; horseId: string | null; outcome: string | null; skillIds: string[]; notes: string | null; id: string; status: string; payWith: string; createdAt: string; riderId: string; riderName: string; level: string; source: string; holdExpiresAt: string | null; owedMinor: number | null }
export interface WaitEntry { id: string; status: string; joinedAt: string; offerExpiresAt: string | null; riderId: string; riderName: string }
export interface Arena { autoMonths?: number | null; slotMinutes?: number; slotWeekdays?: number[]; /** The coaches of the arena. Empty means any coach. */ coaches: { id: string; name: string }[];
  id: string; name: string; maxCapacity: number; supportedLevels: string[]; kind: string | null; surface: string | null; activities: string | null;
  lengthM: number | null; widthM: number | null; sharedUse: boolean; active: boolean; hours: { from: string; to: string }[];
}
export interface Slot { outsideTimings?: boolean;
  id: string; startsAt: string; endsAt: string; arenaId: string; arenaName: string; arenaLevels?: string[]; outdoor: boolean; coachId: string; coachName: string;
  capacity: number; booked: number; blocked: string | null;
  /** The riders holding a place; null for someone who may not see names. */
  riders?: string[] | null;
  rideTypes: { id: string; name: string; priceMinor: number; durationMinutes: number; packageAdjust: number }[];
}
export interface Staff { id: string; fullName: string; role: string }
export interface Horse {
  /** The levels the horse works at. */
  levels: string[];
  /** The ride types it is approved for; empty means any ride. */
  rideTypes: { id: string; name: string }[];
  ownLimits: Partial<Record<'maxRiderWeightKg' | 'minRiderAge' | 'maxSessionsPerDay' | 'maxSessionsPerWeek' | 'minRestMinutes', number>>;
  id: string; name: string; status: string; suitableLevels: string[]; notes: string | null; owner: string | null; stable: string | null; stall: string | null;
  maxRiderWeightKg: number | null; minRiderAge: number | null; maxSessionsPerDay: number | null; maxSessionsPerWeek: number | null; minRestMinutes: number | null; formats: string[]; nextCareDue: string | null; todaySessions?: number; upcomingRides?: number;
}
export interface RideType {
  id: string; name: string; description: string | null; priceMinor: number; durationMinutes: number; minLevel: string;
  minAgeYears: number | null; active: boolean; activeFrom: string | null; activeTo: string | null;
  arenaId: string | null; maxRiderWeightKg: number | null; bookUntilHours: number | null; cancelHours: number | null; horseRequired: boolean; trial: boolean; anyArena: boolean;
  /** A discount in whole per cent, and the price after it. */
  discountPercent: number; finalPriceMinor: number; packageAdjust: number; ownPackageOnly: boolean;
  inArena: boolean; arenaIds: string[]; location: string | null; outdoorCapacity: number | null;
  /** An outdoor ride's opening times, from which the booking calendar works out free times. */
  slotPlan: { weekdays: number[]; hours: { from: string; to: string }[]; coachIds: string[] } | null;
}
export interface PackageType {
  id: string; name: string; classes: number; priceMinor: number; validDays: number | null; active: boolean; defaultRideTypeId: string | null; discountMinor: number;
  levels: string[];
}
export interface Receipt {
  id: string; number: string; amountMinor: number; vatMinor: number; method: string; issuedAt: string;
  riderId: string; riderName: string; forBookingId: string | null; forPackageId: string | null; packageNumber?: string | null; issuedBy: string | null; terminalRef?: string | null;
  seller?: { name: string; taxNumber: string | null; address: string | null; phone: string | null; email: string | null; branchName: string };
}
