import type { RideType } from './types';

export interface SessionPackage { id: string; name: string; balance: number; coversRideTypeIds: string[] }

/** The rides a package can pay for: the ones it lists. One that lists none takes any ride that does not need its own package. */
export function ridesFor(types: RideType[], pkg: Pick<SessionPackage, 'coversRideTypeIds'> | undefined): RideType[] {
  const active = types.filter((t) => t.active);
  if (!pkg) return active;
  return active.filter((t) => (pkg.coversRideTypeIds.length ? pkg.coversRideTypeIds.includes(t.id) : !t.ownPackageOnly));
}

/** How many rides of this type the package still covers. */
export const ridesCovered = (pkg: SessionPackage, type: RideType | undefined): number => Math.floor(pkg.balance / (type?.packageAdjust ?? 1));

/** Whether a package is offered for a ride, in a payment list. The server checks again when booking. */
export const takesRide = (pkg: { coversRideTypeIds: string[] }, rideTypeId: string | null | undefined): boolean => !pkg.coversRideTypeIds.length || (!!rideTypeId && pkg.coversRideTypeIds.includes(rideTypeId));

/** The rides a package pays for (fewest package rides first). */
export const coveredRides = (types: RideType[], pkg: Pick<SessionPackage, 'coversRideTypeIds'>): RideType[] => [...ridesFor(types, pkg)].sort((a, b) => a.packageAdjust - b.packageAdjust);
