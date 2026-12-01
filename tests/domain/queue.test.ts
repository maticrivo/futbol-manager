import { and, eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { testDb, resetDb } from '../db'
import { waitForLockWait } from '../lock-wait'
import { entries, matches, users as memberRows } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { claimOffer, joinQueue, leaveQueue, expireOffers, offerNext } from '@/domain/queue'
import { addGuest, decline, freeSpots, removeGuest, signup, withdraw } from '@/domain/entries'

const now = new Date('2027-03-27T10:00:00Z')
const guestOpen = new Date('2027-03-29T11:00:00Z')
beforeEach(resetDb)

async function setup(memberCount: number) {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const members = await testDb.insert(memberRows)
    .values(Array.from({ length: 18 }, (_, i) => ({ name: `P${i}` }))).returning()
  for (const member of members.slice(0, memberCount)) {
    expect((await signup(testDb, { memberId: member.id, matchId: match.id, now })).ok).toBe(true)
  }
  return { match, members }
}

async function fullMatch() {
  const { match, members } = await setup(14)
  // Every join has the same timestamp, so promotions must break ties by entry ID.
  for (const member of members.slice(14, 17)) {
    expect(await joinQueue(testDb, { memberId: member.id, matchId: match.id, now })).toMatchObject({
      ok: true, value: { createdAt: now, status: 'queued' },
    })
  }
  return { match, members }
}

async function entryId(matchId: number, memberId: string) {
  const [entry] = await testDb.select({ id: entries.id }).from(entries)
    .where(and(eq(entries.matchId, matchId), eq(entries.memberId, memberId)))
  if (!entry) throw new Error(`No entry for member ${memberId} in match ${matchId}`)
  return entry.id
}

function pendingOffers(matchId: number) {
  return testDb.select().from(entries)
    .where(and(eq(entries.matchId, matchId), eq(entries.status, 'offered')))
    .orderBy(entries.createdAt, entries.id)
}

async function pendingOffer(matchId: number) {
  const [offer] = await pendingOffers(matchId)
  return offer ?? null
}

it('offers a freed spot to the oldest queued member, exclusively', async () => {
  const { match, members } = await fullMatch()
  await withdraw(testDb, { entryId: await entryId(match.id, members[0].id), actorMemberId: members[0].id, now })
  const offer = await pendingOffer(match.id)
  expect(offer?.memberId).toBe(members[14].id)
  expect(offer?.status).toBe('offered')
  expect(offer?.offeredAt).toEqual(now)
  expect(offer?.offerExpiresAt).toEqual(new Date(now.getTime() + 30 * 60_000))
  // A public signup cannot steal the reserved spot.
  const steal = await signup(testDb, { memberId: members[17].id, matchId: match.id, now })
  expect(steal).toEqual({ ok: false, code: 'FULL' })
})

it('claims an offer and expires it into the next member', async () => {
  const { match, members } = await fullMatch()
  await withdraw(testDb, { entryId: await entryId(match.id, members[0].id), actorMemberId: members[0].id, now })
  const offer = await pendingOffer(match.id)
  const claimed = await claimOffer(testDb, { entryId: offer!.id, memberId: members[14].id, now: new Date(now.getTime() + 60_000) })
  expect(claimed.ok).toBe(true)
  expect(claimed).toMatchObject({ value: { status: 'confirmed', offeredAt: null, offerExpiresAt: null } })

  const second = await pendingOffer(match.id)
  expect(second).toBeNull()
  // Free another spot, then let the offer expire and move to the third queued member.
  await withdraw(testDb, { entryId: await entryId(match.id, members[1].id), actorMemberId: members[1].id, now })
  expect((await pendingOffer(match.id))?.memberId).toBe(members[15].id)
  const late = new Date(now.getTime() + 31 * 60_000)
  const expired = await expireOffers(testDb, match.id, late)
  expect(expired.expired).toBe(1)
  expect(expired.offered?.memberId).toBe(members[16].id)
  const [formerOffer] = await testDb.select().from(entries)
    .where(eq(entries.id, await entryId(match.id, members[15].id)))
  expect(formerOffer.status).toBe('withdrawn')
})

it('lets a member leave the queue', async () => {
  const { match, members } = await fullMatch()
  const res = await leaveQueue(testDb, { memberId: members[15].id, matchId: match.id, now })
  expect(res.ok).toBe(true)
  expect(res).toMatchObject({ value: { status: 'withdrawn' } })
})

it('makes two simultaneous offers after two withdrawals in a row', async () => {
  const { match, members } = await fullMatch()
  for (const member of members.slice(0, 2)) {
    expect((await withdraw(testDb, {
      entryId: await entryId(match.id, member.id), actorMemberId: member.id, now,
    })).ok).toBe(true)
  }
  expect((await pendingOffers(match.id)).map(offer => offer.memberId))
    .toEqual([members[14].id, members[15].id])
})

it('queues a guest when an offer already reserves the free spot', async () => {
  const { match, members } = await setup(13)
  const hostMemberId = members[0].id
  const guestInput = { hostMemberId, matchId: match.id, now: guestOpen }
  const guest = await addGuest(testDb, { ...guestInput, name: 'Dani' })
  if (!guest.ok) throw new Error(guest.code)
  expect((await joinQueue(testDb, { memberId: members[14].id, matchId: match.id, now: guestOpen })).ok).toBe(true)

  expect((await removeGuest(testDb, {
    entryId: guest.value.id, actorMemberId: hostMemberId, now: guestOpen,
  })).ok).toBe(true)
  expect((await pendingOffer(match.id))?.memberId).toBe(members[14].id)
  expect(await addGuest(testDb, { ...guestInput, name: 'Eli' })).toMatchObject({
    ok: true, value: { kind: 'guest', guestName: 'Eli', status: 'queued' },
  })
})

it('offers a freed spot to a queued guest and the host claims it in their place', async () => {
  const { match, members } = await setup(14)
  const hostMemberId = members[0].id
  const guest = await addGuest(testDb, { hostMemberId, matchId: match.id, name: 'Dani', now: guestOpen })
  if (!guest.ok) throw new Error(guest.code)
  expect(guest.value.status).toBe('queued')

  await withdraw(testDb, { entryId: await entryId(match.id, hostMemberId), actorMemberId: hostMemberId, now: guestOpen })
  const offer = await pendingOffer(match.id)
  expect(offer).toMatchObject({ id: guest.value.id, kind: 'guest', guestName: 'Dani', status: 'offered' })

  const later = new Date(guestOpen.getTime() + 60_000)
  expect(await claimOffer(testDb, { entryId: guest.value.id, memberId: members[1].id, now: later }))
    .toEqual({ ok: false, code: 'NOT_OWNER' })
  expect(await claimOffer(testDb, { entryId: guest.value.id, memberId: hostMemberId, now: later })).toMatchObject({
    ok: true, value: { id: guest.value.id, kind: 'guest', status: 'confirmed', offeredAt: null, offerExpiresAt: null },
  })
})

it('lets a host remove a queued or offered guest and passes the offer on', async () => {
  const { match, members } = await setup(14)
  const hostMemberId = members[0].id
  const queued = await addGuest(testDb, { hostMemberId, matchId: match.id, name: 'Queued', now: guestOpen })
  if (!queued.ok) throw new Error(queued.code)
  expect(await removeGuest(testDb, {
    entryId: queued.value.id, actorMemberId: hostMemberId, now: guestOpen,
  })).toMatchObject({ ok: true, value: { status: 'removed' } })

  const offered = await addGuest(testDb, { hostMemberId, matchId: match.id, name: 'Offered', now: guestOpen })
  if (!offered.ok) throw new Error(offered.code)
  await withdraw(testDb, { entryId: await entryId(match.id, hostMemberId), actorMemberId: hostMemberId, now: guestOpen })
  expect((await pendingOffer(match.id))?.id).toBe(offered.value.id)

  expect(await removeGuest(testDb, {
    entryId: offered.value.id, actorMemberId: hostMemberId, now: guestOpen,
  })).toMatchObject({ ok: true, value: { status: 'removed' } })
  expect(await pendingOffers(match.id)).toEqual([])
})

it('reserves a vacancy before a signup waiting behind the withdrawal can take it', async () => {
  const { match, members } = await fullMatch()
  const departingEntryId = await entryId(match.id, members[0].id)
  const holder = await testDb.$client.connect()
  let withdrawal: ReturnType<typeof withdraw> | undefined
  let admission: ReturnType<typeof signup> | undefined
  try {
    await holder.query('BEGIN')
    await holder.query('SELECT id FROM matches WHERE id = $1 FOR UPDATE', [match.id])

    withdrawal = withdraw(testDb, { entryId: departingEntryId, actorMemberId: members[0].id, now })
    void withdrawal.catch(() => {})
    await waitForLockWait('"matches"."id" = (select "match_id" from "entries" where "entries"."id" = $')

    admission = signup(testDb, { memberId: members[17].id, matchId: match.id, now })
    void admission.catch(() => {})
    await waitForLockWait('"matches"."id" = $1 for update')

    await holder.query('COMMIT')

    const [withdrawn, signedUp] = await Promise.all([withdrawal, admission])
    expect(withdrawn).toMatchObject({ ok: true, value: { status: 'withdrawn' } })
    expect(signedUp).toEqual({ ok: false, code: 'FULL' })
    expect(await pendingOffer(match.id)).toMatchObject({ memberId: members[14].id, status: 'offered' })
  } finally {
    try {
      await holder.query('ROLLBACK')
    } finally {
      holder.release()
      await Promise.allSettled([withdrawal, admission])
    }
  }
}, 10_000)

it('reports zero free spots and allows queueing even when the roster is over capacity', async () => {
  const { match, members } = await setup(14)
  await testDb.update(matches).set({ capacity: 13 }).where(eq(matches.id, match.id))

  expect(await freeSpots(testDb, match.id)).toBe(0)
  await testDb.transaction(async tx => {
    expect(await freeSpots(testDb, match.id, tx)).toBe(0)
  })
  expect(await joinQueue(testDb, { memberId: members[14].id, matchId: match.id, now }))
    .toMatchObject({ ok: true, value: { status: 'queued' } })
})

it('rejects a claim at exactly the offer expiry', async () => {
  const { match, members } = await fullMatch()
  await withdraw(testDb, { entryId: await entryId(match.id, members[0].id), actorMemberId: members[0].id, now })
  const offer = await pendingOffer(match.id)
  if (!offer?.offerExpiresAt) throw new Error('Expected an offer with an expiry')

  expect(await claimOffer(testDb, { entryId: offer.id, memberId: members[14].id, now: offer.offerExpiresAt }))
    .toEqual({ ok: false, code: 'OFFER_EXPIRED' })
})

it('fills two vacancies in one offerNext call and returns the first promotion', async () => {
  const { match, members } = await fullMatch()
  await testDb.update(matches).set({ capacity: 16 }).where(eq(matches.id, match.id))

  expect(await offerNext(testDb, match.id, now))
    .toMatchObject({ memberId: members[14].id, status: 'offered' })
  expect((await pendingOffers(match.id)).map(offer => offer.memberId))
    .toEqual([members[14].id, members[15].id])
})

it('offers the spot to the queue head when a confirmed member declines', async () => {
  const { match, members } = await fullMatch()
  expect(await decline(testDb, { memberId: members[0].id, matchId: match.id, now })).toMatchObject({
    ok: true, value: { status: 'declined' },
  })
  expect(await pendingOffer(match.id)).toMatchObject({ memberId: members[14].id, status: 'offered' })
})

it('passes an offer on to the next member when the offered member says No voy', async () => {
  const { match, members } = await fullMatch()
  await withdraw(testDb, { entryId: await entryId(match.id, members[0].id), actorMemberId: members[0].id, now })
  expect((await pendingOffer(match.id))?.memberId).toBe(members[14].id)

  const later = new Date(now.getTime() + 60_000)
  expect(await decline(testDb, { memberId: members[14].id, matchId: match.id, now: later })).toMatchObject({
    ok: true, value: { status: 'declined', offeredAt: null, offerExpiresAt: null },
  })
  expect(await pendingOffer(match.id)).toMatchObject({ memberId: members[15].id, offeredAt: later })
})

it('takes a queued member out of the line without making an offer', async () => {
  const { match, members } = await fullMatch()
  expect(await decline(testDb, { memberId: members[15].id, matchId: match.id, now })).toMatchObject({
    ok: true, value: { status: 'declined' },
  })
  expect(await pendingOffers(match.id)).toEqual([])
  expect(await freeSpots(testDb, match.id)).toBe(0)
})

it('serializes No voy and a claim on the same offer, ending declined with the spot passed on', async () => {
  const { match, members } = await fullMatch()
  await withdraw(testDb, { entryId: await entryId(match.id, members[0].id), actorMemberId: members[0].id, now })
  const offer = await pendingOffer(match.id)
  if (!offer) throw new Error('Expected an offer')
  const later = new Date(now.getTime() + 60_000)

  const holder = await testDb.$client.connect()
  let claim: ReturnType<typeof claimOffer> | undefined
  let answer: ReturnType<typeof decline> | undefined
  try {
    await holder.query('BEGIN')
    await holder.query('SELECT id FROM matches WHERE id = $1 FOR UPDATE', [match.id])

    claim = claimOffer(testDb, { entryId: offer.id, memberId: members[14].id, now: later })
    void claim.catch(() => {})
    await waitForLockWait('"matches"."id" = (select "match_id" from "entries" where "entries"."id" = $')

    answer = decline(testDb, { memberId: members[14].id, matchId: match.id, now: later })
    void answer.catch(() => {})
    await waitForLockWait('"matches"."id" = $1 for update')

    await holder.query('COMMIT')

    const [claimed, declined] = await Promise.all([claim, answer])
    expect(declined).toMatchObject({ ok: true, value: { status: 'declined' } })
    if (!claimed.ok) expect(claimed.code).toBe('NOT_OFFERED')
    expect(await pendingOffer(match.id)).toMatchObject({ memberId: members[15].id, status: 'offered' })
  } finally {
    try {
      await holder.query('ROLLBACK')
    } finally {
      holder.release()
      await Promise.allSettled([claim, answer])
    }
  }
}, 10_000)

it('passes an offer on with No voy during the guest phase', async () => {
  const { match, members } = await fullMatch()
  await withdraw(testDb, { entryId: await entryId(match.id, members[0].id), actorMemberId: members[0].id, now: guestOpen })
  expect((await pendingOffer(match.id))?.memberId).toBe(members[14].id)
  expect(await decline(testDb, { memberId: members[14].id, matchId: match.id, now: guestOpen })).toMatchObject({
    ok: true, value: { status: 'declined' },
  })
  expect((await pendingOffer(match.id))?.memberId).toBe(members[15].id)
})
