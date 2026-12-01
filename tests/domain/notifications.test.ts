import { eq } from 'drizzle-orm'
import { beforeEach, expect, it, vi } from 'vitest'
import { entries, matches, users, notificationLog, notificationPrefs, pushSubscriptions } from '@/db/schema'
import { ensureBagDuty } from '@/domain/bag'
import { createMatchForDate, openSignupsNow } from '@/domain/matches'
import { createMember, type Member } from '@/domain/members'
import {
  buildNotification,
  deletePushSubscription,
  notifyBagDuty,
  notifyGuestCandidateDecision,
  notifyLiveOffers,
  notifyOffer,
  processDueNotifications,
  savePushSubscription,
  sendMemberNotification,
  sendWebPush,
} from '@/domain/notifications'
import { proposeGuestCandidate } from '@/domain/guestCandidates'
import { clearDecline, decline, signup, withdraw } from '@/domain/entries'
import { expireOffers, joinQueue } from '@/domain/queue'
import { testDb, resetDb } from '../db'

beforeEach(resetDb)

const now = new Date('2027-03-28T12:00:00.000Z')
const subscription = { endpoint: 'https://push/1', p256dh: 'k', auth: 'a' }
const transportOk = () => vi.fn().mockResolvedValue({ statusCode: 201 })
const matchFixture = () => createMatchForDate(testDb, '2027-03-30')

async function subscribedMember(name: string) {
  const { member } = await createMember(testDb, { name })
  await savePushSubscription(testDb, { memberId: member.id, endpoint: `https://push/${member.id}`, p256dh: 'k', auth: 'a' })
  return member
}

function lockReminder(memberId: string) {
  const payload = buildNotification('lock_reminder', 'en', { matchDate: '2027-03-30', url: '/match/1' })
  return { memberId, category: 'lock_reminder' as const, eventKey: 'lock_reminder:match:1', payload, now }
}

it('sends an event at most once per member', async () => {
  const { member } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  const transport = transportOk()
  const input = lockReminder(member.id)

  expect(await sendMemberNotification(testDb, input, transport)).toBe(true)
  expect(await sendMemberNotification(testDb, input, transport)).toBe(false)
  expect(transport).toHaveBeenCalledTimes(1)
})

it('does not send or log an opted-out category', async () => {
  const { member } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  await testDb.insert(notificationPrefs).values({ memberId: member.id, category: 'lock_reminder', enabled: false })
  const transport = transportOk()

  expect(await sendMemberNotification(testDb, lockReminder(member.id), transport)).toBe(false)
  expect(transport).not.toHaveBeenCalled()
  expect(await testDb.select().from(notificationLog)).toEqual([])
})

it('does not send or log for a disabled member even with a valid subscription', async () => {
  const { member } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  await testDb.update(users).set({ status: 'disabled' }).where(eq(users.id, member.id))
  const transport = transportOk()

  expect(await sendMemberNotification(testDb, lockReminder(member.id), transport)).toBe(false)
  expect(transport).not.toHaveBeenCalled()
  expect(await testDb.select().from(notificationLog)).toEqual([])
})

it('does not send or log for a missing member', async () => {
  const transport = transportOk()

  expect(await sendMemberNotification(testDb, lockReminder('00000000-0000-4000-8000-000000000000'), transport)).toBe(false)
  expect(transport).not.toHaveBeenCalled()
  expect(await testDb.select().from(notificationLog)).toEqual([])
})

it('keeps the dedupe marker without subscriptions even if the member later subscribes', async () => {
  const { member } = await createMember(testDb, { name: 'Ana' })
  const transport = transportOk()
  const input = lockReminder(member.id)

  expect(await sendMemberNotification(testDb, input, transport)).toBe(false)
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: member.id, eventKey: input.eventKey, sentAt: now },
  ])
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  expect(await sendMemberNotification(testDb, input, transport)).toBe(false)
  expect(transport).not.toHaveBeenCalled()
})

it('returns false but keeps the dedupe marker if no delivery is accepted', async () => {
  const { member } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  const transport = vi.fn().mockResolvedValue({ statusCode: 500 })
  const input = lockReminder(member.id)

  expect(await sendMemberNotification(testDb, input, transport)).toBe(false)
  expect(await sendMemberNotification(testDb, input, transport)).toBe(false)
  expect(transport).toHaveBeenCalledTimes(1)
  expect(await testDb.select().from(notificationLog)).toMatchObject([{ eventKey: input.eventKey, memberId: member.id }])
})

it('reassigns a resubscribed endpoint, replaces its keys, and can delete it twice', async () => {
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: ben } = await createMember(testDb, { name: 'Ben' })
  await savePushSubscription(testDb, { memberId: ana.id, ...subscription, userAgent: 'old browser' })
  const replacement = { endpoint: subscription.endpoint, memberId: ben.id, p256dh: 'new-k', auth: 'new-a' }
  await savePushSubscription(testDb, replacement)
  expect(await testDb.select().from(pushSubscriptions)).toMatchObject([{ ...replacement, userAgent: null }])

  await deletePushSubscription(testDb, subscription.endpoint)
  await deletePushSubscription(testDb, subscription.endpoint)
  expect(await testDb.select().from(pushSubscriptions)).toEqual([])
})

it('counts only 2xx deliveries and removes only 404 and 410 subscriptions', async () => {
  const { member } = await createMember(testDb, { name: 'Ana' })
  for (const statusCode of [199, 200, 299, 300, 404, 410, 500]) {
    await savePushSubscription(testDb, { ...subscription, memberId: member.id, endpoint: `https://push/${statusCode}` })
  }
  const transport = vi.fn(async ({ endpoint }: { endpoint: string }) => ({
    statusCode: Number(new URL(endpoint).pathname.slice(1)),
  }))

  expect(await sendWebPush(testDb, member.id, lockReminder(member.id).payload, transport)).toEqual({ sent: 2, removed: 2 })
  const remaining = await testDb.select({ endpoint: pushSubscriptions.endpoint }).from(pushSubscriptions)
  expect(remaining.map(row => row.endpoint).sort()).toEqual([199, 200, 299, 300, 500].map(code => `https://push/${code}`))
})

it('tries both devices and removes the stale second endpoint before rethrowing the first rejection', async () => {
  const { member } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  const staleEndpoint = 'https://push/2'
  await savePushSubscription(testDb, { memberId: member.id, ...subscription, endpoint: staleEndpoint })
  const error = new Error('network failure')
  const transport = vi.fn(async ({ endpoint }: { endpoint: string }) => {
    if (endpoint === subscription.endpoint) throw error
    return { statusCode: 410 }
  })

  await expect(sendWebPush(testDb, member.id, lockReminder(member.id).payload, transport)).rejects.toBe(error)
  expect(transport.mock.calls.map(([row]) => row.endpoint)).toEqual([subscription.endpoint, staleEndpoint])
  expect(await testDb.select({ endpoint: pushSubscriptions.endpoint }).from(pushSubscriptions))
    .toEqual([{ endpoint: subscription.endpoint }])
})

it.each(['he', 'en', 'es'])('builds all %s payloads with non-empty localized copy and the supplied URL', locale => {
  const url = '/match/1'
  for (const event of ['signup_open', 'guest_phase', 'lock_reminder', 'queue_offer', 'bill_ready', 'payment_reminder'] as const) {
    const payload = buildNotification(event, locale, { matchDate: '2027-03-30', venue: 'Pitch 1', month: '2027-03', url })
    expect(payload.title.trim()).not.toBe('')
    expect(payload.body.trim()).not.toBe('')
    expect(payload.url).toBe(url)
    expect(payload.title + payload.body).not.toContain('{{')
  }
  expect(buildNotification('signup_open', locale, { matchDate: '2027-03-30', venue: 'Pitch 1', url }).body)
    .toMatch(/2027-03-30.*Pitch 1/)
  expect(buildNotification('bill_ready', locale, { month: '2027-03', url }).body).toContain('2027-03')
})

it('falls back to English for unknown locales', () => {
  const data = { url: '/', matchDate: '2027-03-30' }
  const english = buildNotification('signup_open', 'en', data)
  expect(buildNotification('signup_open', 'he', data)).not.toEqual(english)
  expect(buildNotification('signup_open', 'es', data)).not.toEqual(english)
  expect(buildNotification('signup_open', 'toString', data)).toEqual(english)
})

it('renders the offer reminder in each locale', () => {
  const data = { matchDate: '2027-03-30', url: '/' }
  expect(buildNotification('queue_offer_reminder', 'en', data).title).toBe('Your offer expires soon')
  expect(buildNotification('queue_offer_reminder', 'he', data).title).toBe('ההצעה שלך עומדת לפוג')
  expect(buildNotification('queue_offer_reminder', 'es', data).title).toBe('Tu oferta está por vencer')
})

it('notifies a promotion from expireOffers once using the entry ID', async () => {
  const match = await matchFixture()
  await testDb.update(matches).set({ capacity: 1 }).where(eq(matches.id, match.id))
  const { member: first } = await createMember(testDb, { name: 'First' })
  const { member: next } = await createMember(testDb, { name: 'Next' })
  await testDb.insert(entries).values([
    { matchId: match.id, kind: 'member', memberId: first.id, status: 'offered', offerExpiresAt: now },
    { matchId: match.id, kind: 'member', memberId: next.id, status: 'queued' },
  ])
  await savePushSubscription(testDb, { memberId: next.id, ...subscription })
  const transport = transportOk()
  const { expired, offered } = await expireOffers(testDb, match.id, now)
  expect(expired).toBe(1)
  if (!offered) throw new Error('Expected an offer after expiration')

  await notifyOffer(testDb, { ...offered, memberId: null }, match, transport)
  expect(transport).not.toHaveBeenCalled()
  await notifyOffer(testDb, offered, match, transport)
  await notifyOffer(testDb, offered, match, transport)
  expect(transport).toHaveBeenCalledTimes(1)
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: next.id, eventKey: `queue_offer:${offered.id}:${now.getTime()}` },
  ])
})

it('notifies a guest’s host when the guest is offered a spot', async () => {
  const match = await matchFixture()
  const host = await subscribedMember('Host')
  await testDb.insert(entries).values({
    matchId: match.id, kind: 'guest', guestName: 'Dani', hostMemberId: host.id, memberId: null,
    status: 'offered', offeredAt: now, offerExpiresAt: new Date(now.getTime() + 30 * 60_000),
  })
  const [offered] = await testDb.select().from(entries).where(eq(entries.status, 'offered'))
  const transport = transportOk()

  expect(await notifyOffer(testDb, offered, match, transport, now)).toBe(true)
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: host.id, eventKey: `queue_offer:${offered.id}:${now.getTime()}` },
  ])
})

it('pushes live offers for one match immediately and only once', async () => {
  const match = await matchFixture()
  const other = await createMatchForDate(testDb, '2027-04-06')
  const { member: next } = await createMember(testDb, { name: 'Next' })
  const { member: elsewhere } = await createMember(testDb, { name: 'Elsewhere' })
  const { member: gone } = await createMember(testDb, { name: 'Gone' })
  await savePushSubscription(testDb, { memberId: next.id, ...subscription })
  await savePushSubscription(testDb, { memberId: elsewhere.id, ...subscription, endpoint: 'https://push/2' })
  const future = new Date(now.getTime() + 15 * 60_000)
  await testDb.insert(entries).values([
    { matchId: match.id, kind: 'member', memberId: next.id, status: 'offered', offeredAt: now, offerExpiresAt: future },
    { matchId: other.id, kind: 'member', memberId: elsewhere.id, status: 'offered', offeredAt: now, offerExpiresAt: future },
    { matchId: match.id, kind: 'member', memberId: gone.id, status: 'offered', offeredAt: now, offerExpiresAt: now },
  ])
  const transport = transportOk()

  expect(await notifyLiveOffers(testDb, match.id, now, transport)).toBe(1)
  expect(await notifyLiveOffers(testDb, match.id, now, transport)).toBe(0)
  expect(transport).toHaveBeenCalledTimes(1)
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ memberId: next.id }),
    expect.objectContaining({ title: 'A spot opened up' }),
  )
})

it('reminds once on the last tick before an offer expires', async () => {
  const match = await matchFixture()
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: ana.id, ...subscription })
  const expires = new Date(now.getTime() + 15 * 60_000)
  const [offer] = await testDb.insert(entries).values({
    matchId: match.id, kind: 'member', memberId: ana.id,
    status: 'offered', offeredAt: now, offerExpiresAt: expires,
  }).returning()
  const transport = transportOk()

  expect(await processDueNotifications(testDb, now, transport)).toEqual({ sent: 1 })
  expect(await processDueNotifications(testDb, new Date(expires.getTime() - 11 * 60_000), transport)).toEqual({ sent: 0 })
  const lastTick = new Date(expires.getTime() - 4 * 60_000)
  expect(await processDueNotifications(testDb, lastTick, transport)).toEqual({ sent: 1 })
  expect(await processDueNotifications(testDb, lastTick, transport)).toEqual({ sent: 0 })

  expect(transport).toHaveBeenCalledTimes(2)
  expect((await testDb.select().from(notificationLog)).map(row => row.eventKey).sort()).toEqual([
    `queue_offer:${offer.id}:${now.getTime()}`,
    `queue_offer_reminder:${offer.id}:${now.getTime()}`,
  ].sort())
})

it('reminds a guest’s host before the offer expires', async () => {
  const match = await matchFixture()
  const host = await subscribedMember('Host')
  const expires = new Date(now.getTime() + 15 * 60_000)
  await testDb.insert(entries).values({
    matchId: match.id, kind: 'guest', guestName: 'Dani', hostMemberId: host.id, memberId: null,
    status: 'offered', offeredAt: now, offerExpiresAt: expires,
  })
  const transport = transportOk()

  expect(await processDueNotifications(testDb, now, transport)).toEqual({ sent: 1 })
  expect(await processDueNotifications(testDb, new Date(expires.getTime() - 4 * 60_000), transport)).toEqual({ sent: 1 })
  expect(transport).toHaveBeenLastCalledWith(
    expect.objectContaining({ memberId: host.id }),
    expect.objectContaining({ title: 'Your offer expires soon' }),
  )
})

it('mutes the offer reminder when queue offers are disabled', async () => {
  const match = await matchFixture()
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: ana.id, ...subscription })
  await testDb.insert(notificationPrefs).values({ memberId: ana.id, category: 'queue_offer', enabled: false })
  await testDb.insert(entries).values({
    matchId: match.id, kind: 'member', memberId: ana.id,
    status: 'offered', offeredAt: now, offerExpiresAt: new Date(now.getTime() + 4 * 60_000),
  })
  const transport = transportOk()

  expect(await processDueNotifications(testDb, now, transport)).toEqual({ sent: 0 })
  expect(transport).not.toHaveBeenCalled()
})

it('does not remind for an offer that is no longer live', async () => {
  const match = await matchFixture()
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: ana.id, ...subscription })
  await testDb.insert(entries).values({
    matchId: match.id, kind: 'member', memberId: ana.id,
    status: 'confirmed', offeredAt: null, offerExpiresAt: null,
  })
  const transport = transportOk()

  expect(await processDueNotifications(testDb, now, transport)).toEqual({ sent: 0 })
  expect(transport).not.toHaveBeenCalled()
})

it.each([
  ['signup_open', '2027-03-26T06:00:00.000Z', '2027-03-26T06:30:00.000Z'],
  ['guest_phase', '2027-03-29T11:00:00.000Z', '2027-03-29T11:30:00.000Z'],
  ['lock_reminder', '2027-03-30T09:30:00.000Z', '2027-03-30T10:00:00.000Z'],
] as const)('scans %s at both inclusive boundaries, deduping concurrent ticks', async (category, start, end) => {
  const match = await matchFixture()
  const { member: ana } = await createMember(testDb, { name: 'Ana', locale: 'es' })
  const { member: ben } = await createMember(testDb, { name: 'Ben', locale: 'he' })
  await savePushSubscription(testDb, { memberId: ana.id, ...subscription })
  await savePushSubscription(testDb, { memberId: ben.id, ...subscription, endpoint: 'https://push/2' })
  const transport = transportOk()
  const opening = new Date(start)
  const closing = new Date(end)
  expect(await processDueNotifications(testDb, new Date(+opening - 1), transport)).toEqual({ sent: 0 })
  expect(await processDueNotifications(testDb, new Date(+closing + 1), transport)).toEqual({ sent: 0 })
  expect(await testDb.select().from(notificationLog)).toEqual([])

  const results = await Promise.all([
    processDueNotifications(testDb, opening, transport),
    processDueNotifications(testDb, opening, transport),
  ])
  expect(results.reduce((total, result) => total + result.sent, 0)).toBe(2)
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ memberId: ana.id }),
    buildNotification(category, 'es', { matchDate: '2027-03-30', venue: match.venue, url: '/' }),
  )
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ memberId: ben.id }),
    buildNotification(category, 'he', { matchDate: '2027-03-30', venue: match.venue, url: '/' }),
  )
  expect(await processDueNotifications(testDb, closing, transport)).toEqual({ sent: 0 })
  await testDb.delete(notificationLog)
  expect(await processDueNotifications(testDb, closing, transport)).toEqual({ sent: 2 })
  const closingLogs = await testDb.select().from(notificationLog)
  expect(closingLogs.map((row) => row.memberId).sort()).toEqual([ana.id, ben.id].sort())
  for (const member of [ana, ben]) {
    expect(closingLogs.find((row) => row.memberId === member.id)).toMatchObject({
      eventKey: `${category}:match:${match.id}`,
      sentAt: closing,
    })
  }
})

it('sends signup_open at a custom signup time, not nine hours later', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const signupAt = new Date('2027-03-25T12:00:00.000Z')
  await testDb.update(matches).set({ signupOpensAt: signupAt }).where(eq(matches.id, match.id))
  const { member } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  const transport = transportOk()

  expect(await processDueNotifications(testDb, new Date('2027-03-25T11:59:00.000Z'), transport)).toEqual({ sent: 0 })
  expect(await processDueNotifications(testDb, signupAt, transport)).toEqual({ sent: 1 })
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { eventKey: `signup_open:match:${match.id}`, memberId: member.id, sentAt: signupAt },
  ])
})

it('sends the signup push on the next tick after Open signups now', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const { member } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  const openedAt = new Date('2027-03-26T05:00:00.000Z')

  const opened = await openSignupsNow(testDb, { actorId: admin.id, matchId: match.id, now: openedAt })
  expect(opened.ok).toBe(true)
  expect(await processDueNotifications(testDb, openedAt, transportOk())).toEqual({ sent: 1 })
})

it('sends the later scheduled match notification when only its window is due', async () => {
  await matchFixture()
  const later = await createMatchForDate(testDb, '2027-03-31')
  const { member } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })
  const transport = transportOk()
  const laterSignupWindow = new Date('2027-03-27T06:00:00.000Z')

  expect(await processDueNotifications(testDb, laterSignupWindow, transport)).toEqual({ sent: 1 })
  expect(transport).toHaveBeenCalledTimes(1)
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { eventKey: `signup_open:match:${later.id}`, memberId: member.id, sentAt: laterSignupWindow },
  ])
})

it('scans every live offer, skipping expired offers and disabled users', async () => {
  const match = await matchFixture()
  const anotherMatch = await createMatchForDate(testDb, '2027-04-06')
  const { member: live } = await createMember(testDb, { name: 'Live' })
  const { member: expired } = await createMember(testDb, { name: 'Expired' })
  const { member: disabled } = await createMember(testDb, { name: 'Disabled' })
  await testDb.update(users).set({ status: 'disabled' }).where(eq(users.id, disabled.id))
  const future = new Date('2027-03-28T12:30:00.000Z')
  const [firstOffer, secondOffer] = await testDb.insert(entries).values([
    { matchId: match.id, kind: 'member', memberId: live.id, status: 'offered', offeredAt: now, offerExpiresAt: future },
    { matchId: anotherMatch.id, kind: 'member', memberId: live.id, status: 'offered', offeredAt: now, offerExpiresAt: future },
    { matchId: match.id, kind: 'member', memberId: expired.id, status: 'offered', offeredAt: now, offerExpiresAt: now },
    { matchId: match.id, kind: 'member', memberId: disabled.id, status: 'offered', offeredAt: now, offerExpiresAt: future },
  ]).returning()
  for (const member of [live, expired, disabled]) {
    await savePushSubscription(testDb, { ...subscription, memberId: member.id, endpoint: `https://push/${member.id}` })
  }
  const transport = transportOk()

  expect(await processDueNotifications(testDb, now, transport)).toEqual({ sent: 2 })
  expect(await processDueNotifications(testDb, now, transport)).toEqual({ sent: 0 })
  expect(transport).toHaveBeenCalledTimes(2)
  expect(await testDb.select().from(notificationLog).orderBy(notificationLog.id)).toEqual(expect.arrayContaining(
    [firstOffer, secondOffer].map(({ id }) => expect.objectContaining({
      memberId: live.id, eventKey: `queue_offer:${id}:${now.getTime()}`, sentAt: now,
    })),
  ))
  expect(await testDb.select().from(notificationLog)).toHaveLength(2)
})

it('scans bill_ready within 30 minutes of Jerusalem 09:00 on the first for the previous month', async () => {
  await matchFixture()
  const { member: active } = await createMember(testDb, { name: 'Ana' })
  const { member: disabled } = await createMember(testDb, { name: 'Ben' })
  await testDb.update(users).set({ status: 'disabled' }).where(eq(users.id, disabled.id))
  await savePushSubscription(testDb, { memberId: active.id, ...subscription })
  await savePushSubscription(testDb, { memberId: disabled.id, ...subscription, endpoint: 'https://push/2' })
  const transport = transportOk()

  for (const outside of ['2027-04-01T05:29:59.999Z', '2027-04-01T06:30:00.001Z', '2027-04-02T06:00:00.000Z']) {
    expect(await processDueNotifications(testDb, new Date(outside), transport)).toEqual({ sent: 0 })
  }
  expect(await testDb.select().from(notificationLog)).toEqual([])
  const opening = new Date('2027-04-01T05:30:00.000Z')
  const closing = new Date('2027-04-01T06:30:00.000Z')
  expect(await processDueNotifications(testDb, opening, transport)).toEqual({ sent: 1 })
  expect(await processDueNotifications(testDb, closing, transport)).toEqual({ sent: 0 })
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ memberId: active.id }),
    expect.objectContaining({ body: expect.stringContaining('2027-03'), url: '/bill' }),
  )
  await testDb.delete(notificationLog)
  expect(await processDueNotifications(testDb, closing, transport)).toEqual({ sent: 1 })
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { eventKey: 'bill_ready:2027-03', memberId: active.id, sentAt: closing },
  ])
})

async function answeringMembers(matchId: number) {
  const names = ['unanswered', 'withdrawn', 'expired', 'removed', 'declined', 'confirmed', 'queued', 'offered'] as const
  const made = {} as Record<(typeof names)[number], Member>
  for (const name of names) made[name] = (await createMember(testDb, { name })).member
  const offerUntil = new Date('2027-03-30T10:45:00.000Z') // a live offer, so the offer push is also due
  for (const status of ['withdrawn', 'expired', 'removed', 'declined', 'confirmed', 'queued', 'offered'] as const) {
    await testDb.insert(entries).values({
      matchId, kind: 'member', memberId: made[status].id, status,
      ...(status === 'offered' ? { offeredAt: new Date('2027-03-26T06:00:00.000Z'), offerExpiresAt: offerUntil } : {}),
    })
  }
  for (const member of Object.values(made)) {
    await savePushSubscription(testDb, { ...subscription, memberId: member.id, endpoint: `https://push/${member.id}` })
  }
  return made
}

const undecided = ['unanswered', 'withdrawn', 'expired', 'removed'] as const
const everyone = [...undecided, 'declined', 'confirmed', 'queued', 'offered'] as const

it.each([
  ['signup_open', '2027-03-26T06:00:00.000Z', undecided],
  ['guest_phase', '2027-03-29T11:00:00.000Z', everyone],
  ['lock_reminder', '2027-03-30T09:30:00.000Z', undecided],
] as const)('sends %s only to its audience and logs only those members', async (category, at, audience) => {
  const match = await matchFixture()
  const made = await answeringMembers(match.id)
  const transport = transportOk()
  const { title } = buildNotification(category, 'en', { matchDate: '2027-03-30', venue: match.venue, url: '/' })

  await processDueNotifications(testDb, new Date(at), transport)
  const expected = audience.map(key => made[key].id).sort()
  const pushed = transport.mock.calls.filter(([, payload]) => payload.title === title).map(([sub]) => sub.memberId)
  expect(pushed.sort()).toEqual(expected)
  const logged = (await testDb.select().from(notificationLog))
    .filter(row => row.eventKey === `${category}:match:${match.id}`).map(row => row.memberId)
  expect(logged.sort()).toEqual(expected)
})

it('reminds about each match by the answer for that match only', async () => {
  const thisWeek = await matchFixture()
  const nextWeek = await createMatchForDate(testDb, '2027-04-06')
  const { member: outNextWeek } = await createMember(testDb, { name: 'Out next week' })
  const { member: outThisWeek } = await createMember(testDb, { name: 'Out this week' })
  await testDb.insert(entries).values([
    { matchId: nextWeek.id, kind: 'member', memberId: outNextWeek.id, status: 'declined' },
    { matchId: thisWeek.id, kind: 'member', memberId: outThisWeek.id, status: 'declined' },
  ])
  for (const member of [outNextWeek, outThisWeek]) {
    await savePushSubscription(testDb, { ...subscription, memberId: member.id, endpoint: `https://push/${member.id}` })
  }
  const transport = transportOk()

  expect(await processDueNotifications(testDb, new Date('2027-03-30T09:30:00.000Z'), transport)).toEqual({ sent: 1 })
  expect(transport).toHaveBeenCalledWith(expect.objectContaining({ memberId: outNextWeek.id }), expect.anything())
})

it('still sends the monthly bill to a member who said No voy', async () => {
  const match = await matchFixture()
  const { member } = await createMember(testDb, { name: 'Ana' })
  await testDb.insert(entries).values({ matchId: match.id, kind: 'member', memberId: member.id, status: 'declined' })
  await savePushSubscription(testDb, { memberId: member.id, ...subscription })

  expect(await processDueNotifications(testDb, new Date('2027-04-01T06:00:00.000Z'), transportOk())).toEqual({ sent: 1 })
})

it('reminds a member who goes back to undecided later in the lock-reminder window', async () => {
  const match = await matchFixture()
  const made = await answeringMembers(match.id)
  const transport = transportOk()

  await processDueNotifications(testDb, new Date('2027-03-30T09:30:00.000Z'), transport)
  expect(transport.mock.calls.map(([sub]) => sub.memberId)).not.toContain(made.declined.id)
  const cleared = await clearDecline(testDb, { memberId: made.declined.id, matchId: match.id, now: new Date('2027-03-30T09:35:00.000Z') })
  expect(cleared.ok).toBe(true)
  expect(await processDueNotifications(testDb, new Date('2027-03-30T09:40:00.000Z'), transport)).toEqual({ sent: 1 })
  expect(transport).toHaveBeenLastCalledWith(expect.objectContaining({ memberId: made.declined.id }), expect.anything())
})

it('pushes a second offer made on the same entry after the member passed and rejoined', async () => {
  const match = await matchFixture()
  await testDb.update(matches).set({ capacity: 1 }).where(eq(matches.id, match.id))
  const [holder, waiter, filler] = await Promise.all(['Holder', 'Waiter', 'Filler']
    .map(async name => (await createMember(testDb, { name })).member))
  await savePushSubscription(testDb, { memberId: waiter.id, ...subscription })
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000)
  const transport = transportOk()
  const leave = async (memberId: string, when: Date) => {
    const [row] = await testDb.select({ id: entries.id }).from(entries).where(eq(entries.memberId, memberId))
    expect((await withdraw(testDb, { entryId: row.id, actorMemberId: memberId, now: when })).ok).toBe(true)
  }

  expect((await signup(testDb, { memberId: holder.id, matchId: match.id, now: at(0) })).ok).toBe(true)
  expect((await joinQueue(testDb, { memberId: waiter.id, matchId: match.id, now: at(0) })).ok).toBe(true)
  await leave(holder.id, at(1))
  expect(await processDueNotifications(testDb, at(1), transport)).toEqual({ sent: 1 })

  expect((await decline(testDb, { memberId: waiter.id, matchId: match.id, now: at(2) })).ok).toBe(true)
  expect((await signup(testDb, { memberId: filler.id, matchId: match.id, now: at(3) })).ok).toBe(true)
  expect((await joinQueue(testDb, { memberId: waiter.id, matchId: match.id, now: at(4) })).ok).toBe(true)
  await leave(filler.id, at(5))
  expect(await processDueNotifications(testDb, at(5), transport)).toEqual({ sent: 1 })
  expect(transport).toHaveBeenCalledTimes(2)
})

it('notifies confirmed members once about the bag duty', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const [ana, beto] = await Promise.all(['Ana', 'Beto'].map(subscribedMember))
  await subscribedMember('Caro') // subscribed, but not on the roster
  for (const id of [ana.id, beto.id]) {
    await signup(testDb, { memberId: id, matchId: match.id, now: new Date('2027-03-27T10:00:00Z') })
  }
  const at = new Date('2027-03-30T16:00:00Z')
  const { duty } = await ensureBagDuty(testDb, { matchId: match.id, now: at, random: () => 0 })
  const transport = transportOk()

  const first = await notifyBagDuty(testDb, { match, duty: duty!, transport, now: at })
  const second = await notifyBagDuty(testDb, { match, duty: duty!, transport, now: at })
  expect(first).toBe(2)
  expect(second).toBe(0)
  expect(transport).toHaveBeenCalledTimes(2)
})

it('renders the backup-less copy without a dangling backup', () => {
  const payload = buildNotification('bag_duty', 'es', { name: 'Ana', backup: '—', url: '/' })
  expect(payload.body).toBe('Ana se lleva el bolso. Suplente: —.')
})

async function candidateFixture() {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: proposer } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, {
    memberId: proposer.id, endpoint: `https://push/${proposer.id}`, p256dh: 'k', auth: 'a',
  })
  const proposed = await proposeGuestCandidate(testDb, {
    proposerMemberId: proposer.id, matchId: match.id, name: 'Dani',
    now: new Date('2027-03-26T06:00:00Z'),
  })
  if (!proposed.ok) throw new Error(proposed.code)
  return { candidate: proposed.value, proposer }
}

it('sends one decision push per outcome and dedupes retries', async () => {
  const { candidate, proposer } = await candidateFixture()
  const transport = transportOk()

  expect(await notifyGuestCandidateDecision(testDb, { candidate, entryStatus: 'confirmed', transport, now })).toBe(true)
  expect(await notifyGuestCandidateDecision(testDb, { candidate, entryStatus: 'confirmed', transport, now })).toBe(false)
  expect(transport).toHaveBeenCalledTimes(1)
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: proposer.id, eventKey: `guest_candidate:${candidate.id}:approved` },
  ])
})

it('uses the queued and rejected event keys', async () => {
  const { candidate } = await candidateFixture()
  const transport = transportOk()
  await notifyGuestCandidateDecision(testDb, { candidate, entryStatus: 'queued', transport, now })
  await notifyGuestCandidateDecision(testDb, { candidate, entryStatus: null, transport, now })
  expect((await testDb.select().from(notificationLog)).map(r => r.eventKey)).toEqual([
    `guest_candidate:${candidate.id}:queued`,
    `guest_candidate:${candidate.id}:rejected`,
  ])
})

it('builds the approved copy with the guest name and date', () => {
  expect(buildNotification('guest_candidate_approved', 'en', {
    name: 'Dani', matchDate: '2027-03-30', url: '/',
  })).toEqual({ title: 'Guest approved', body: 'Dani was approved for the match on 2027-03-30.', url: '/' })
})
