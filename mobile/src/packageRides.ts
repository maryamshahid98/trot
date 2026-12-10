import type { Pack, RideType } from './types';

export type SessionPackage = Pick<Pack, 'id' | 'name' | 'balance' | 'defaultRideTypeId'>;

/** The rides a package can pay for: a package for a ride that needs its own (Show Jumping) takes only that one, any other takes the rest. */
export function ridesFor(types: RideType[], pkg: Pick<SessionPackage, 'defaultRideTypeId'> | undefined): RideType[] {
  const active = types.filter((t) => t.active);
  if (!pkg) return active;
  const own = active.find((t) => t.id === pkg.defaultRideTypeId && t.ownPackageOnly);
  return own ? [own] : active.filter((t) => !t.ownPackageOnly);
}
/** How many rides of this type the package still covers. */
export const ridesCovered = (pkg: SessionPackage, type: RideType | undefined): number => Math.floor(pkg.balance / (type?.packageAdjust ?? 1));
/** The ride a package is for (its default ride type), which is what its card names. None means the card says "All rides". */
export const includedRide = (types: RideType[], pkg: Pick<SessionPackage, 'defaultRideTypeId'>): RideType | undefined => types.find((t) => t.active && t.id === pkg.defaultRideTypeId);

/** Why a package cannot take even one session of this ride, and what to do about it. */
export function tooFewRides(types: RideType[], pkg: SessionPackage, type: RideType): string {
  const takes = `${type.name} takes ${type.packageAdjust} ${type.packageAdjust === 1 ? 'ride' : 'rides'} from the package for each session, but ${pkg.balance === 0 ? 'none are' : pkg.balance === 1 ? 'only 1 is' : `only ${pkg.balance} are`} left.`;
  const fit = ridesFor(types, pkg).filter((t) => ridesCovered(pkg, t) > 0).map((t) => t.name);
  return `${takes} What you can do: ${fit.length ? `choose ${fit.join(' or ')}, ` : ''}or ask the club for a new package.`;
}
