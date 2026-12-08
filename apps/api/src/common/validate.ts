import { BadRequestException } from '@nestjs/common';
import type { ZodType } from 'zod';

type Issue = { path: PropertyKey[]; code: string; message: string; origin?: string; minimum?: unknown; maximum?: unknown };

/** The library's own wording ("Too small: expected string to have >=1 characters") means nothing at a front desk. */
function plain(i: Issue): string {
  if (i.message === 'Invalid email address') return 'is not a valid email address';
  const generic = /^(Too small|Too big|Invalid input|Invalid option|Invalid string)/.test(i.message);
  if (!generic) return i.message;
  if (i.code === 'invalid_type') return 'is required';
  if (i.code === 'invalid_value') return 'is not one of the choices';
  if (i.code === 'too_small') return i.origin === 'string' ? (Number(i.minimum) <= 1 ? 'is required' : `needs at least ${i.minimum} characters`) : i.origin === 'array' ? 'choose at least one' : `must be at least ${i.minimum}`;
  if (i.code === 'too_big') return i.origin === 'string' ? `can be at most ${i.maximum} characters` : i.origin === 'array' ? 'has too many choices' : `must be at most ${i.maximum}`;
  return 'is not valid';
}

/**
 * Where a NUL character (0x00) is hiding in the input, as a field path, or null. PostgreSQL cannot store it, so it would otherwise reach the
 * database and come back as a 500. It is never part of a real name, note or search. Very deep nesting is refused the same way.
 */
// Also refused: other control characters (they can break lines in calendar files, emails and logs). Tab and line breaks (LF, CR+LF) stay allowed for notes.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\r(?!\n)|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/; // the last two: half of an emoji, which no database can store
function findNul(v: unknown, path: string, depth = 0): string | null {
  if (typeof v === 'string') return CONTROL.test(v) ? path : null;
  if (v === null || typeof v !== 'object') return null;
  if (depth > 32) return path;
  for (const [k, x] of Object.entries(v)) {
    const here = path ? `${path}.${k}` : k;
    if (CONTROL.test(k)) return here;
    const hit = findNul(x, here, depth + 1);
    if (hit !== null) return hit;
  }
  return null;
}

/** A box left empty is missing, not badly written. */
const leftEmpty = (input: unknown, path: PropertyKey[]) =>
  path.length > 0 && path.reduce<unknown>((v, k) => (v as Record<PropertyKey, unknown> | null | undefined)?.[k], input) === '';

/** Checks input against a zod schema. Unknown fields are dropped. A bad request becomes a 400 listing each field. */
export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const bad = findNul(input, '');
  if (bad !== null) throw new BadRequestException({ message: 'The request is not valid.', problems: [{ field: bad, message: 'contains a character that is not allowed' }] });
  const r = schema.safeParse(input ?? {});
  if (!r.success) {
    throw new BadRequestException({
      message: 'The request is not valid.',
      // One message per field: the first thing wrong is the thing to fix.
      problems: (r.error.issues as unknown as Issue[])
        .map((i) => ({ field: i.path.join('.'), message: leftEmpty(input, i.path) ? 'is required' : plain(i) }))
        .filter((p, n, all) => all.findIndex((q) => q.field === p.field) === n),
    });
  }
  return r.data;
}
