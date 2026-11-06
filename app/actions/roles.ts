/**
 * Roles Server Actions
 *
 * Handles admin-initiated major role assignments (Toastmaster, Speakers, etc.).
 * Called from the admin Role Management panel (app/admin/roles/roles-form.tsx).
 */
'use server'

import { checkAdmin } from '@/lib/auth-guard'
import { persistMajorRoles, UnknownMemberError, type VacatedRole } from '@/lib/roles-logic'
import { revalidateMeetingViews } from '@/lib/revalidate'
import { fail, type ActionResult } from '@/lib/action-result'
import { db } from '@/lib/db'
import { BACKUP_SPEAKER } from '@/lib/roles'
import { syncRolesPostsAfterSave } from '@/lib/next-meeting-roles'
import { refreshSheetsAfterRoleSave } from '@/lib/agenda-sheet'
import { isGooglePermissionError, serviceAccountDeniedMessage } from '@/lib/google-api'

/**
 * Saves all major role assignments for a meeting.
 *
 * Role names outside MAJOR_ROLES are discarded server-side — the write
 * re-stamps `assignedAt`, so accepting a minor role here would overwrite the
 * wizard's roster and corrupt the participation tracker's recency data.
 *
 * Also brings everything that prints the roles up to date: the agenda sheet, if
 * the meeting has one (lib/agenda-sheet.ts), and the #next-meeting-roles Discord
 * post (lib/next-meeting-roles.ts). The roles are saved either way, so a failure
 * in either comes back as a warning, never a failure.
 *
 * @param meetingId   - Target meeting ID.
 * @param assignments - Array of { roleName, userId } pairs.
 */
export async function saveAllMajorRoles(
    meetingId: string,
    assignments: { roleName: string, userId: string }[]
): Promise<ActionResult<{ warning?: string }>> {
    const denied = await checkAdmin();
    if (denied) return denied;

    const backupBefore = await db.roleAssignment.findFirst({
        where: { meetingId, roleName: BACKUP_SPEAKER },
        select: { userId: true }
    });

    let vacated: VacatedRole[];
    try {
        vacated = await persistMajorRoles(meetingId, assignments);
    } catch (error) {
        if (error instanceof UnknownMemberError) return fail(error.message);
        throw error;
    }
    revalidateMeetingViews();

    const warnings = vacated.map(({ roleName, holder }) =>
        `${holder} was ${roleName}, so that slot is now empty. Fill it from Edit Agenda on the dashboard.`);

    const backupAfter = assignments.find((a) => a.roleName === BACKUP_SPEAKER);
    const backupChanged = !!backupAfter && (backupAfter.userId || null) !== (backupBefore?.userId ?? null);

    try {
        await refreshSheetsAfterRoleSave(meetingId, { backupChanged });
    } catch (error) {
        console.error('Agenda sheet update after a role save failed:', error);
        const reason = isGooglePermissionError(error)
            ? serviceAccountDeniedMessage()
            : error instanceof Error ? error.message : 'Unknown error.';
        warnings.push(`The roles were saved, but the agenda sheet was NOT updated: ${reason}`);
    }

    try {
        await syncRolesPostsAfterSave(meetingId, { backupChanged });
    } catch (error) {
        console.error('Discord next-meeting roles post failed:', error);
        warnings.push('The roles were saved, but updating #next-meeting-roles on Discord failed — please post them there yourself.');
    }

    return warnings.length > 0 ? { success: true, warning: warnings.join(' ') } : { success: true };
}

/**
 * Saves the meeting's guest speaker name (a free-text field, not a member).
 *
 * Deliberately NOT routed through persistMajorRoles: a guest is not a User
 * row, so it lives on the Meeting itself (like theme/qotd). The value is
 * inert until the Toastmaster marks the meeting a Guest Education Session —
 * only then does buildRoleMap() surface it over Speaker 3 — so the admin can
 * set it at any point during planning without side effects.
 */
export async function saveGuestSpeakerName(meetingId: string, name: string): Promise<ActionResult> {
    const denied = await checkAdmin();
    if (denied) return denied;

    await db.meeting.update({
        where: { id: meetingId },
        data: { guestSpeakerName: name.trim() || null }
    });

    revalidateMeetingViews();
    return { success: true };
}
