/**
 * Role Management keeps the agenda sheet current.
 *
 * Saving major roles used to reach the sheet only at the 6:30 PM pre-meeting
 * refresh, so for days the sheet could show people who no longer held a role,
 * with nothing in the UI to say so.
 *
 * The real writer needs Google credentials, so these tests pass a fake one and
 * assert on what it would have written.
 */
import { test, describe, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { db, resetDb, createMeeting, createMembers, assignRole } from './helpers/db'
import { refreshMeetingSheet, refreshSheetsAfterRoleSave } from '@/lib/agenda-sheet'
import { persistMajorRoles } from '@/lib/roles-logic'
import { BACKUP_SPEAKER } from '@/lib/roles'
import type { updateAgendaSheet } from '@/lib/google-api'

type Write = {
  token: string | null
  sheetId: string
  theme: string
  qotd: string
  roleMap: Record<string, string>
  unassignedNames: string[]
}

let writes: Write[]
const fakeWriter: typeof updateAgendaSheet = async (token, sheetId, theme, qotd, roleMap, _csv, unassignedNames) => {
  writes.push({ token, sheetId, theme, qotd, roleMap, unassignedNames })
}

let thisWeek: string
let nextWeek: string
let members: Record<string, { id: string; firstName: string }>

const giveSheet = (meetingId: string, sheetId: string) =>
  db.meeting.update({
    where: { id: meetingId },
    data: { googleSheetId: sheetId, googleSheetUrl: `https://sheets.example/${sheetId}`, theme: 'Space', qotd: 'Which planet?' },
  })

before(() => resetDb())

beforeEach(async () => {
  await resetDb()
  writes = []
  thisWeek = (await createMeeting(new Date('2026-10-17T01:45:00Z'))).id
  nextWeek = (await createMeeting(new Date('2026-10-24T01:45:00Z'))).id
  members = await createMembers(['Ada', 'Brian', 'Cleo', 'Dev', 'Eve'])
  await assignRole(thisWeek, 'Speaker 1', members.Ada.id)
  await assignRole(thisWeek, 'Timer', members.Cleo.id)
})

describe('a meeting with an agenda sheet', () => {
  beforeEach(() => giveSheet(thisWeek, 'this-week-sheet'))

  test('has its sheet rewritten with the new holder', async () => {
    await persistMajorRoles(thisWeek, [{ roleName: 'Speaker 1', userId: members.Brian.id }])
    await refreshSheetsAfterRoleSave(thisWeek, { backupChanged: false }, fakeWriter)

    assert.equal(writes.length, 1)
    assert.equal(writes[0].sheetId, 'this-week-sheet')
    assert.equal(writes[0].roleMap['Speaker 1'], 'Brian')
    assert.equal(writes[0].roleMap['Speaker #1'], 'Brian', 'the template prints the "#" label')
    assert.ok(writes[0].unassignedNames.includes('Ada'), 'the old holder belongs under "No Roles"')
    assert.ok(!writes[0].unassignedNames.includes('Brian'))
  })

  test('writes as the service account and keeps the stored theme and question', async () => {
    await refreshSheetsAfterRoleSave(thisWeek, { backupChanged: false }, fakeWriter)

    assert.equal(writes[0].token, null)
    assert.equal(writes[0].theme, 'Space')
    assert.equal(writes[0].qotd, 'Which planet?')
  })

  test('drops a minor role its holder gave up for a major one', async () => {
    await persistMajorRoles(thisWeek, [{ roleName: 'Speaker 1', userId: members.Cleo.id }])
    await refreshSheetsAfterRoleSave(thisWeek, { backupChanged: false }, fakeWriter)

    assert.equal(writes[0].roleMap['Speaker 1'], 'Cleo')
    assert.equal(writes[0].roleMap['Timer'], undefined, 'Timer should print as TBD')
  })

  test('changing the Backup Speaker also rewrites the following meeting, where their slot landed', async () => {
    await giveSheet(nextWeek, 'next-week-sheet')
    await persistMajorRoles(thisWeek, [{ roleName: BACKUP_SPEAKER, userId: members.Dev.id }])
    await refreshSheetsAfterRoleSave(thisWeek, { backupChanged: true }, fakeWriter)

    assert.deepEqual(writes.map((w) => w.sheetId).sort(), ['next-week-sheet', 'this-week-sheet'])
    const following = writes.find((w) => w.sheetId === 'next-week-sheet')!
    assert.ok(
      ['Speaker 1', 'Speaker 2', 'Speaker 3'].some((slot) => following.roleMap[slot] === 'Dev'),
      'the carried speaker slot is missing from the following sheet'
    )
  })

  test('an unchanged Backup Speaker leaves the following meeting alone', async () => {
    await giveSheet(nextWeek, 'next-week-sheet')
    await refreshSheetsAfterRoleSave(thisWeek, { backupChanged: false }, fakeWriter)

    assert.deepEqual(writes.map((w) => w.sheetId), ['this-week-sheet'])
  })

  test('one sheet failing still attempts the other, then reports the failure', async () => {
    await giveSheet(nextWeek, 'next-week-sheet')
    const failThisWeek: typeof updateAgendaSheet = async (token, sheetId, ...rest) => {
      if (sheetId === 'this-week-sheet') throw new Error('Google said no')
      await fakeWriter(token, sheetId, ...rest)
    }

    await assert.rejects(
      refreshSheetsAfterRoleSave(thisWeek, { backupChanged: true }, failThisWeek),
      /Google said no/
    )
    assert.deepEqual(writes.map((w) => w.sheetId), ['next-week-sheet'])
  })
})

describe('a meeting without an agenda sheet', () => {
  test('has nothing written, and that is not a failure', async () => {
    await refreshSheetsAfterRoleSave(thisWeek, { backupChanged: false }, fakeWriter)
    assert.deepEqual(writes, [])
  })

  test('reports there was nothing to refresh', async () => {
    assert.equal(await refreshMeetingSheet(thisWeek, fakeWriter), false)
  })
})
