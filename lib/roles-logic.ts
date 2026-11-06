/**
 * Role Persistence Module
 *
 * Owns every roster write: the admin Role Management panel and the agenda
 * wizard. Kept out of the server actions so it can be exercised without a
 * Next.js request context (see tests/roles-recency.test.ts).
 *
 * Each write is scoped to exactly the role names its caller owns. This is a
 * correctness boundary, not just tidiness: the delete-then-create below
 * re-stamps `assignedAt`, which the Role Management panel's participation
 * tracker shows as "days ago" and the Backup Speaker carry-forward uses as its
 * marker. Letting a minor role through would make its holder look
 * freshly-served there without them having done anything. (The minor-role
 * rotation itself dates history by meeting, so it is immune — see
 * lib/agenda-logic.ts.)
 */

import type { Prisma } from '@prisma/client'
import { db } from './db'
import { MAJOR_ROLES, MINOR_ROLES, BACKUP_SPEAKER } from './roles'

/**
 * Every role the Role Management panel owns.
 *
 * BACKUP_SPEAKER is admin-assigned alongside the major roles but is deliberately
 * NOT one of them — it confers no duties, so lib/agenda-logic.ts keeps its holder
 * eligible for a minor role and excludes it from the recency sort. It has to be
 * listed explicitly here; a MAJOR_ROLES-only whitelist would silently discard
 * every standby assignment the panel submits.
 */
export const PANEL_ROLES: ReadonlySet<string> = new Set([...MAJOR_ROLES, BACKUP_SPEAKER])

/**
 * Roles the agenda wizard may write. The Toastmaster is never among them (an
 * admin sets it, and the wizard is usually run by the Toastmaster). The other
 * major roles join only when the caller unlocked "Edit Major Roles".
 */
export function wizardRoles(includeMajorRoles: boolean): ReadonlySet<string> {
  const roles = new Set<string>(MINOR_ROLES)
  if (includeMajorRoles) {
    for (const r of PANEL_ROLES) if (r !== 'Toastmaster') roles.add(r)
  }
  return roles
}

/**
 * Drops any assignment whose role is not one the Role Management panel owns.
 *
 * Server actions are publicly callable POST endpoints, so the payload cannot be
 * trusted to match what the form rendered — an authenticated admin (or a stale
 * client bundle) can post arbitrary role names.
 *
 * @param assignments - Raw { roleName, userId } pairs from the client.
 * @returns Only the pairs naming a role the panel is allowed to write.
 */
export function filterToPanelRoles<T extends { roleName: string }>(assignments: T[]): T[] {
  return assignments.filter((a) => PANEL_ROLES.has(a.roleName))
}

/** Thrown when a payload names someone who is not an approved member. */
export class UnknownMemberError extends Error {
  constructor() {
    super('One of the selected people is no longer an approved member. Reload the page and try again.')
    this.name = 'UnknownMemberError'
  }
}

/** Thrown when a roster gives a major role holder a minor role without the override. */
export class MajorRoleClashError extends Error {
  constructor(holder: string) {
    super(`${holder} holds a major role at this meeting, so they can't also take a minor role. Reload the page to see the latest roles and choose someone else, or tick Allow Multiple Roles to give them both.`)
    this.name = 'MajorRoleClashError'
  }
}

/**
 * What a save does about a member holding both a major and a minor role:
 *   - 'vacate': whoever this save makes a major role holder gives up their minor
 *     role. Someone who already held a major role keeps theirs, since that double
 *     was made on purpose with Allow Multiple Roles.
 *   - 'refuse': the save fails, changing nothing.
 *   - 'keep':   allowed (Allow Multiple Roles is on).
 */
export type MajorMinorDoubles = 'vacate' | 'refuse' | 'keep'

/** A minor role freed because its holder was given a major role. */
export type VacatedRole = { roleName: string; holder: string }

type RoleRowWithUser = { user: { firstName: string; lastName: string } | null }
const fullName = (row: RoleRowWithUser) => `${row.user?.firstName} ${row.user?.lastName}`

async function majorHolderIds(tx: Tx, meetingId: string): Promise<Set<string>> {
  const rows = await tx.roleAssignment.findMany({
    where: { meetingId, roleName: { in: MAJOR_ROLES }, userId: { not: null } },
    select: { userId: true },
  })
  return new Set(rows.map((row) => row.userId!))
}

/**
 * Replaces a meeting's assignments for the roles in `allowedRoles`.
 *
 * Uses a transactional delete-then-create so the swap is atomic. The delete is
 * scoped to the accepted role names only, leaving every other role (and its
 * `assignedAt` history) untouched.
 *
 * `assignedAt` is carried forward for any role whose holder is unchanged.
 * Callers post all of their roles on every save, so without this a single
 * swap would re-date every other role — a member assigned weeks ago would
 * look freshly served in the participation tracker. Only a genuine
 * change of holder counts as new participation.
 *
 * A change of Backup Speaker also gives the new standby a speaking slot at the
 * next scheduled meeting (see carryBackupForward).
 *
 * @param meetingId    - Target meeting ID.
 * @param assignments  - { roleName, userId } pairs; an empty userId clears the role.
 * @param allowedRoles - The roles this caller owns; anything else is dropped.
 * @param doubles      - What to do about a member holding a major and a minor role.
 * @returns The minor roles given up under 'vacate', for the caller to report.
 * @throws UnknownMemberError when a userId is not an approved account.
 * @throws MajorRoleClashError under 'refuse', when the result would double someone up.
 */
export async function persistRoles(
  meetingId: string,
  assignments: { roleName: string; userId: string }[],
  allowedRoles: ReadonlySet<string>,
  doubles: MajorMinorDoubles = 'keep'
): Promise<VacatedRole[]> {
  const accepted = assignments.filter((a) => allowedRoles.has(a.roleName))
  if (accepted.length === 0) return []

  const roleNames = accepted.map((a) => a.roleName)
  const userIds = [...new Set(accepted.map((a) => a.userId).filter(Boolean))]
  const now = new Date()

  // Read and write inside one interactive transaction so the timestamps being
  // carried forward cannot be invalidated by a concurrent save.
  return db.$transaction(async (tx) => {
    const known = await tx.user.count({
      where: { id: { in: userIds }, role: { in: ['MEMBER', 'ADMIN'] } },
    })
    if (known !== userIds.length) throw new UnknownMemberError()

    const previous = await tx.roleAssignment.findMany({
      where: { meetingId, roleName: { in: roleNames } },
    })
    const previousByRole = new Map(previous.map((row) => [row.roleName, row]))
    const majorHoldersBefore = await majorHolderIds(tx, meetingId)

    await tx.roleAssignment.deleteMany({
      where: { meetingId, roleName: { in: roleNames } },
    })

    await tx.roleAssignment.createMany({
      data: accepted
        .filter((a) => !!a.userId)
        .map((a) => {
          const prior = previousByRole.get(a.roleName)
          const sameHolder = prior?.userId === a.userId
          return {
            meetingId,
            roleName: a.roleName,
            userId: a.userId,
            assignedAt: sameHolder && prior ? prior.assignedAt : now,
          }
        }),
    })

    if (roleNames.includes(BACKUP_SPEAKER)) {
      const before = previousByRole.get(BACKUP_SPEAKER)
      const after = await tx.roleAssignment.findFirst({ where: { meetingId, roleName: BACKUP_SPEAKER } })
      if (before?.userId !== after?.userId) await carryBackupForward(tx, meetingId, before, after)
    }

    if (doubles === 'keep') return []

    const majorHolders = [...await majorHolderIds(tx, meetingId)]
    const minorRowsOf = (holders: string[]) => tx.roleAssignment.findMany({
      where: { meetingId, roleName: { in: MINOR_ROLES }, userId: { in: holders } },
      include: { user: true },
    })

    if (doubles === 'refuse') {
      const [clash] = await minorRowsOf(majorHolders)
      if (clash) throw new MajorRoleClashError(fullName(clash))
      return []
    }

    const given = await minorRowsOf(majorHolders.filter((id) => !majorHoldersBefore.has(id)))
    await tx.roleAssignment.deleteMany({ where: { id: { in: given.map((row) => row.id) } } })
    return given.map((row) => ({ roleName: row.roleName, holder: fullName(row) }))
  })
}

/** The booked speaking slots a Backup Speaker is carried forward into. */
export const SPEAKER_SLOTS = ['Speaker 1', 'Speaker 2', 'Speaker 3']

type Tx = Prisma.TransactionClient
type StandbyRow = { userId: string | null; assignedAt: Date }

/** The next scheduled meeting after this one, where a Backup Speaker change lands. */
export async function followingMeetingId(meetingId: string): Promise<string | null> {
  const meeting = await db.meeting.findUnique({ where: { id: meetingId }, select: { date: true } })
  if (!meeting) return null
  const following = await db.meeting.findFirst({
    where: { status: 'SCHEDULED', date: { gt: meeting.date } },
    orderBy: { date: 'asc' },
    select: { id: true },
  })
  return following?.id ?? null
}

/**
 * Follows a change of a meeting's Backup Speaker into the next scheduled
 * meeting: the new standby is given an open Speaker 1-3 slot there, and the
 * slot the old standby was automatically given is taken back.
 *
 * An automatic slot is recognised by its `assignedAt`, which is copied from
 * the standby row that produced it. persistRoles keeps `assignedAt` for an
 * unchanged holder, so the marker survives later saves of the next meeting,
 * and is lost (correctly) as soon as an admin moves that person themselves.
 */
async function carryBackupForward(tx: Tx, meetingId: string, before?: StandbyRow, after?: StandbyRow | null) {
  const meeting = await tx.meeting.findUnique({ where: { id: meetingId }, select: { date: true } })
  if (!meeting) return
  const next = await tx.meeting.findFirst({
    where: { status: 'SCHEDULED', date: { gt: meeting.date } },
    orderBy: { date: 'asc' },
  })
  if (!next) return

  if (before?.userId) {
    await tx.roleAssignment.deleteMany({
      where: {
        meetingId: next.id,
        userId: before.userId,
        roleName: { in: SPEAKER_SLOTS },
        assignedAt: before.assignedAt,
      },
    })
  }
  if (after?.userId) await giveSpeakerSlot(tx, next, after)
}

/**
 * Puts a former standby into a random open speaker slot of `meeting`.
 *
 * Does nothing when they already have any role there (no double-booking) or
 * every slot is taken; the Role Management panel then shows its reminder.
 * Speaker 3 is avoided while a guest speaker name is set, since a Guest
 * Education Session prints the guest over that row.
 */
async function giveSpeakerSlot(
  tx: Tx,
  meeting: { id: string; guestSpeakerName: string | null },
  standby: StandbyRow
) {
  const rows = await tx.roleAssignment.findMany({ where: { meetingId: meeting.id } })
  if (rows.some((r) => r.userId === standby.userId)) return

  const open = SPEAKER_SLOTS
    .filter((slot) => !(slot === 'Speaker 3' && meeting.guestSpeakerName?.trim()))
    .filter((slot) => !rows.some((r) => r.roleName === slot && r.userId))
  if (open.length === 0) return

  await tx.roleAssignment.create({
    data: {
      meetingId: meeting.id,
      roleName: open[Math.floor(Math.random() * open.length)],
      userId: standby.userId,
      assignedAt: standby.assignedAt,
    },
  })
}

/**
 * Gives a newly scheduled (or re-enabled) meeting the Backup Speaker of the
 * meeting before it, if that standby has not already been carried forward to
 * a later meeting. The counterpart of carryBackupForward for when the next
 * meeting did not exist yet at the time the standby was chosen.
 */
export async function carryBackupInto(meetingId: string) {
  await db.$transaction(async (tx) => {
    const meeting = await tx.meeting.findUnique({ where: { id: meetingId } })
    if (!meeting || meeting.status !== 'SCHEDULED') return

    const previous = await tx.meeting.findFirst({
      where: { date: { lt: meeting.date }, status: { not: 'CANCELLED' } },
      orderBy: { date: 'desc' },
    })
    if (!previous) return
    const standby = await tx.roleAssignment.findFirst({
      where: { meetingId: previous.id, roleName: BACKUP_SPEAKER, userId: { not: null } },
    })
    if (!standby) return

    const alreadyCarried = await tx.roleAssignment.findFirst({
      where: {
        userId: standby.userId,
        roleName: { in: SPEAKER_SLOTS },
        assignedAt: standby.assignedAt,
        meeting: { date: { gt: previous.date } },
      },
    })
    if (!alreadyCarried) await giveSpeakerSlot(tx, meeting, standby)
  })
}

/**
 * The Role Management panel's write: major roles plus the Backup Speaker. A
 * member it newly gives a major role gives up any minor role they held here.
 */
export function persistMajorRoles(
  meetingId: string,
  assignments: { roleName: string; userId: string }[]
) {
  return persistRoles(meetingId, assignments, PANEL_ROLES, 'vacate')
}
