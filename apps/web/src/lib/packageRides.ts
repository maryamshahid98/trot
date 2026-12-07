import type { RideType } from './types';

export interface SessionPackage { id: string; name: string; balance: number; defaultRideTypeId: string | null }

/** The rides a package can pay for: a package for a ride that needs its own (Show Jumping) takes only that one, any other takes the rest. */
export function ridesFor(types: RideType[], pkg: Pick<SessionPackage, 'defaultRideTypeId'> | undefined): RideType[] {
  const active = types.filter((t) => t.active);
  if (!pkg) return active;
  const own = active.find((t) => t.id === pkg.defaultRideTypeId && t.ownPackageOnly);
  return own ? [own] : active.filter((t) => !t.ownPackageOnly);
}

/** How many rides of this type the package still covers. */
export const ridesCovered = (pkg: SessionPackage, type: RideType | undefined): number => Math.floor(pkg.balance / (type?.packageAdjust ?? 1));

/**
 * What a package can be used on, in words: the rides it pays for, grouped by how many package rides each booking takes, and the
 * rides it does not pay for.
 */
/** The rides a package pays for (fewest package rides first) and the active ones it does not. */
export function splitRides(types: RideType[], pkg: Pick<SessionPackage, 'defaultRideTypeId'>): { covered: RideType[]; excluded: RideType[] } {
  const covered = [...ridesFor(types, pkg)].sort((a, b) => a.packageAdjust - b.packageAdjust);
  return { covered, excluded: types.filter((t) => t.active && !covered.includes(t)) };
}

export function paysFor(types: RideType[], pkg: Pick<SessionPackage, 'defaultRideTypeId'>): { yes: string; no: string } {
  const covered = ridesFor(types, pkg);
  const takes = [...new Set(covered.map((t) => t.packageAdjust))].sort((a, b) => a - b);
  const no = types.filter((t) => t.active && !covered.includes(t)).map((t) => t.name).join(', ');
  // Everything at one rate: naming every ride would only make it harder to read.
  if (!no && takes.length === 1) return { yes: `All rides (${takes[0]} ${takes[0] === 1 ? 'ride' : 'rides'} each)`, no };
  return {
    yes: takes.map((n) => `${covered.filter((t) => t.packageAdjust === n).map((t) => t.name).join(', ')} (${n} ${n === 1 ? 'ride' : 'rides'} each)`).join(' · '),
    no,
  };
}

/** Why a package cannot take even one session of this ride, and what to do about it. */
export function tooFewRides(types: RideType[], pkg: SessionPackage, type: RideType, family: boolean): string {
  const takes = `${type.name} takes ${type.packageAdjust} ${type.packageAdjust === 1 ? 'ride' : 'rides'} from the package for each session, but ${pkg.balance === 0 ? 'none are' : pkg.balance === 1 ? 'only 1 is' : `only ${pkg.balance} are`} left.`;
  const fit = ridesFor(types, pkg).filter((t) => ridesCovered(pkg, t) > 0).map((t) => t.name);
  const other = fit.length ? `choose ${fit.join(' or ')}, ` : '';
  return `${takes} What you can do: ${other}${family ? 'or ask the club for a new package.' : 'sell a new package, or book this ride on its own and pay for it (Bookings tab, Book sessions).'}`;
}
