import dotenv from 'dotenv'
import { and, count, eq, inArray, sql } from 'drizzle-orm'
import { createDb, type Db } from '../src/db'
import { entries, matches } from '../src/db/schema'

dotenv.config({ path: '.env.test', quiet: true })

export const testDb = createDb(process.env.TEST_DATABASE_URL!, { max: 5 })

/** Inserts a guest entry directly for fixtures that used the removed addGuest helper. */
export async function insertGuest(
  db: Db,
  { hostMemberId, matchId, name, now }: { hostMemberId: string; matchId: number; name: string; now: Date },
) {
  const [match] = await db.select({ capacity: matches.capacity }).from(matches).where(eq(matches.id, matchId))
  if (!match) throw new Error(`Match ${matchId} not found`)
  const [taken] = await db.select({ total: count() }).from(entries)
    .where(and(eq(entries.matchId, matchId), inArray(entries.status, ['confirmed', 'offered'])))
  const [guest] = await db.insert(entries).values({
    matchId,
    hostMemberId,
    guestName: name.trim(),
    kind: 'guest',
    memberId: null,
    status: Number(taken.total) < match.capacity ? 'confirmed' : 'queued',
    createdAt: now,
    updatedAt: now,
  }).returning()
  return guest
}

const tables = [
  'notification_logs',
  'notification_prefs',
  'push_subscriptions',
  'audit_logs',
  'guest_payments',
  'payment_allocations',
  'payments',
  'expenses',
  'charges',
  'bag_duties',
  'guest_candidates',
  'entries',
  'matches',
  'session',
  'account',
  'user',
  'settings',
]

export async function resetDb() {
  await testDb.execute(sql.raw(
    `TRUNCATE TABLE ${tables.map(t => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
  ))
}
