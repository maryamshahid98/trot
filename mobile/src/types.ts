export interface Mine { id: string; fullName: string; dateOfBirth?: string; level?: string; status?: string; medicalNotes?: string | null; allergies?: string | null; weightKg?: number | null }
export interface RideType {
  id: string; name: string; description: string | null; priceMinor: number; finalPriceMinor: number; durationMinutes: number; active: boolean;
  packageAdjust: number; ownPackageOnly: boolean;
}
/** A free time of a ride, with the date it falls on in club time. */
export interface Free {
  id: string; date: string; startsAt: string; endsAt: string; arenaName: string; coachName: string; capacity: number; booked: number; outdoor: boolean;
  blocked: string | null; rideTypes: { id: string; name: string; priceMinor: number; durationMinutes: number; packageAdjust: number }[];
}
export interface Booking {
  id: string; number: string; status: string; attendance: string | null; payWith: string; holdExpiresAt: string | null; riderId: string; riderName: string; title: string;
  startsAt: string; endsAt: string; seriesId: string | null; rideTypeId: string | null; rideType: string; arenaName: string | null; packageNumber: string | null;
  payAtSession: boolean; inReview: boolean; priceMinor: number; receiptNumber: string | null;
}
export interface Pack {
  id: string; number: string; name: string; balance: number; status: string; validUntil: string | null; defaultRideTypeId: string | null;
  totalMinor: number; paidMinor: number; dueMinor: number; booked: number; used: number;
}
export interface Occurrence { id: string; title: string; status: string; arenaName: string; coachName: string; startsAt: string; endsAt: string; booked: number; capacity: number }
export interface RosterBooking { id: string; status: string; attendance: string | null; riderName: string; inReview?: boolean; payWith: string }
