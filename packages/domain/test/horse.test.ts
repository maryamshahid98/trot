import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHorse } from "../src/index.ts";
import type { HorseAssignment } from "../src/index.ts";
import { at, horse, occ, policy } from "./fixtures.ts";

const asg = (id: string, day: number, hStart: number, hEnd: number): HorseAssignment => ({ horseId: "h1", occurrenceId: id, startsAt: at(day, hStart), endsAt: at(day, hEnd) });
const o = occ({ startsAt: at(8, 16), endsAt: at(8, 17) });
const run = (assignments: HorseAssignment[], extra: Partial<Parameters<typeof checkHorse>[0]> = {}) =>
  checkHorse({ horse: horse(), occurrence: o, riderLevels: ["beginner"], assignments, policy, ...extra });
const codes = (r: ReturnType<typeof run>) => r.reasons.map((x) => x.code);

test("a rested, suitable horse can be assigned", () => assert.equal(run([]).allowed, true));

test("a horse that is resting, injured or on medical hold cannot be assigned", () => {
  for (const status of ["resting", "injured", "medical_hold", "retired"] as const) {
    assert.ok(codes(run([], { horse: horse({ status }) })).includes("HORSE_UNAVAILABLE"));
  }
});

test("a horse works in an arena when they share a level, and only for levels it is approved for", () => {
  // A beginner and intermediate horse: fine in a beginner, an intermediate or a mixed arena; not in an advanced-only arena.
  for (const arenaLevels of [["beginner"], ["intermediate"], ["beginner", "intermediate", "advanced"], ["advanced", "intermediate"]] as const) {
    assert.ok(!codes(run([], { arenaLevels })).includes("ARENA_UNSUITABLE"), arenaLevels.join());
  }
  assert.ok(codes(run([], { arenaLevels: ["advanced"] })).includes("ARENA_UNSUITABLE"));
  assert.ok(!codes(run([])).includes("ARENA_UNSUITABLE"), "an arena that is not given is not checked");
  assert.ok(codes(run([], { riderLevels: ["advanced"] })).includes("LEVEL_UNSUITABLE"));
});

test("an arena is matched by the horse's own levels, not by the riders it carries", () => {
  // An advanced horse that also carries intermediate riders: it works in an advanced arena, not in an intermediate-only one.
  const h = horse({ levels: ["advanced"], suitableLevels: ["intermediate", "advanced"] });
  assert.ok(!codes(run([], { horse: h, arenaLevels: ["advanced"], riderLevels: ["intermediate"] })).includes("ARENA_UNSUITABLE"));
  assert.ok(codes(run([], { horse: h, arenaLevels: ["intermediate"], riderLevels: ["intermediate"] })).includes("ARENA_UNSUITABLE"));
});

test("a horse approved for some types of ride is used only for those; one with none listed does any ride", () => {
  const beach = horse({ rideTypeIds: ["beach", "desert"] });
  assert.ok(!codes(run([], { horse: beach, rideTypeId: "beach" })).includes("RIDE_TYPE_UNSUITABLE"));
  assert.ok(!codes(run([], { horse: beach, rideTypeId: "desert" })).includes("RIDE_TYPE_UNSUITABLE"));
  assert.ok(codes(run([], { horse: beach, rideTypeId: "trail" })).includes("RIDE_TYPE_UNSUITABLE"));
  assert.ok(!codes(run([], { horse: horse(), rideTypeId: "trail" })).includes("RIDE_TYPE_UNSUITABLE"), "no list means any ride");
  assert.ok(!codes(run([], { horse: horse({ rideTypeIds: [] }), rideTypeId: "trail" })).includes("RIDE_TYPE_UNSUITABLE"));
  assert.ok(!codes(run([], { horse: beach })).includes("RIDE_TYPE_UNSUITABLE"), "a class has no ride type, so it is not limited");
  assert.ok(!codes(run([], { horse: beach, rideTypeId: null })).includes("RIDE_TYPE_UNSUITABLE"));
});

test("a horse cannot be in two classes at once", () => {
  assert.ok(codes(run([asg("x", 8, 16, 17)])).includes("HORSE_OVERLAP"));
});

test("a horse's own rest time is used instead of the club's", () => {
  const justBefore: HorseAssignment = { horseId: "h1", occurrenceId: "x", startsAt: at(8, 15), endsAt: at(8, 15) + 30 * 60_000 };
  const rest = (minRestMinutes: number) => codes(run([justBefore], { horse: horse({ minRestMinutes }) }));
  assert.ok(!rest(0).includes("HORSE_REST_GAP"));
  assert.ok(rest(240).includes("HORSE_REST_GAP"));
});

test("with no rest set, a horse can work back to back", () => {
  const rightBefore: HorseAssignment = { horseId: "h1", occurrenceId: "x", startsAt: at(8, 15), endsAt: at(8, 16) };
  assert.equal(policy.horseMinRestBetweenMinutes, 0);
  assert.equal(run([rightBefore]).allowed, true);
});

test("a horse needs the rest the club sets between sessions", () => {
  const sixty = { policy: { ...policy, horseMinRestBetweenMinutes: 60 } };
  const thirtyMinutesBefore: HorseAssignment = { horseId: "h1", occurrenceId: "x", startsAt: at(8, 15), endsAt: at(8, 15) + 30 * 60_000 };
  assert.ok(codes(run([thirtyMinutesBefore], sixty)).includes("HORSE_REST_GAP"));
  const twoHoursBefore: HorseAssignment = { horseId: "h1", occurrenceId: "y", startsAt: at(8, 13), endsAt: at(8, 14) };
  assert.equal(run([twoHoursBefore], sixty).allowed, true);
});

test("a horse has no daily limit unless one is set", () => {
  const many = [8, 9, 10, 11, 12, 13].map((h) => asg(`s${h}`, 8, h, h + 1));
  assert.equal(policy.horseMaxSessionsPerDay, null);
  assert.ok(!codes(run(many)).includes("HORSE_DAILY_LIMIT"));
});

test("the daily limit, when one is set, stops a fourth session in one day", () => {
  const three = [asg("a", 8, 8, 9), asg("b", 8, 10, 11), asg("c", 8, 13, 14)];
  const limited = { policy: { ...policy, horseMaxSessionsPerDay: 3 } };
  assert.ok(codes(run(three, limited)).includes("HORSE_DAILY_LIMIT"));
  assert.equal(run(three.slice(0, 2), limited).allowed, true);
  assert.ok(codes(run(three, { horse: horse({ maxSessionsPerDay: 3 }) })).includes("HORSE_DAILY_LIMIT"), "a horse's own limit counts too");
});

test("a horse has no weekly limit unless one is set", () => {
  const sessions: HorseAssignment[] = [];
  for (let d = 5; d <= 11; d++) { sessions.push(asg(`m${d}`, d, 8, 9)); sessions.push(asg(`n${d}`, d, 11, 12)); sessions.push(asg(`p${d}`, d, 14, 15)); }
  assert.equal(policy.horseMaxSessionsPerWeek, null);
  assert.ok(!codes(run(sessions, { weekKeyOf: () => "same", dayKeyOf: (ms) => String(ms) })).includes("HORSE_WEEKLY_LIMIT"));
});

test("the weekly limit counts sessions in the same club week", () => {
  const sessions: HorseAssignment[] = [];
  for (let d = 5; d <= 11; d++) { sessions.push(asg(`m${d}`, d, 8, 9)); sessions.push(asg(`n${d}`, d, 11, 12)); }
  const weekly = run(sessions, { policy: { ...policy, horseMaxSessionsPerWeek: 5 }, weekKeyOf: () => "same", dayKeyOf: (ms) => String(ms) });
  assert.ok(codes(weekly).includes("HORSE_WEEKLY_LIMIT"));
});

test("the club can change the limits", () => {
  const three = [asg("a", 8, 8, 9), asg("b", 8, 10, 11), asg("c", 8, 13, 14)];
  assert.equal(run(three, { policy: { ...policy, horseMaxSessionsPerDay: 4 } }).allowed, true);
});
