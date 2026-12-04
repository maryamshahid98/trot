// The things the browser tests need: an arena with opening hours and a coach, open slots for tomorrow onwards, and a family.
// Made through the API where there is a route for it, so it follows the same rules as the screens.
import pg from 'pg';

export const BRANCH = '00000000-0000-0000-0000-0000000000b1';
const COACH = '00000000-0000-0000-0000-0000000000a2';

export async function makeData({ api, adminUrl, password, stamp }) {
  const post = async (path, token, body) => {
    const r = await fetch(api + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const text = await r.text();
    if (!r.ok) throw new Error(`Test data: POST ${path} answered ${r.status} ${text}`);
    return JSON.parse(text);
  };
  const signIn = async (identifier) => (await post('/auth/login', null, { identifier, password })).accessToken;
  const manager = await signIn('maha@example.test');
  const reception = await signIn('sara@example.test');

  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  const arenaName = `Test arena ${stamp}`;
  const arena = (await db.query('INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,$2,6) RETURNING id', [BRANCH, arenaName])).rows[0].id;
  await db.query(`INSERT INTO arena_hours (arena_id, opens_at, closes_at) VALUES ($1,'08:00','12:00')`, [arena]);
  await db.query('INSERT INTO arena_coaches (arena_id, coach_id) VALUES ($1,$2)', [arena, COACH]);
  await db.end();

  const rideName = `Test ride ${stamp}`;
  await post('/ride-types', manager, { branchId: BRANCH, name: rideName, durationMinutes: 60, priceMinor: 10000 });
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  await post('/slots', manager, { branchId: BRANCH, arenaId: arena, from: day(2), to: day(4) });

  const riderName = `Test Child ${stamp}`;
  await post('/riders/families', reception, {
    branchId: BRANCH,
    parent: { name: `Test Parent ${stamp}`, phone: `+9715${String(stamp).slice(-8).padStart(8, '0')}`, email: `parent.${stamp}@example.test`, allowLogin: false },
    children: [{ fullName: riderName, dateOfBirth: '2015-03-01', weightKg: 35, level: 'beginner' }],
  });
  return { arenaName, rideName, riderName };
}
