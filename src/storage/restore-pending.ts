import { type BackupData, buildBackupFile, readReplaceUndo, replaceUndoComplete, serializeBackup } from '../domain/backup';
import type { Profile } from '../domain/profile';
import { storeYoungestDeclaredBirthYear } from './age-guard';
import { writeBackupData } from './backup';
import { storeProfile } from './kv';
import { kvStore } from './kv-store';

const RESTORE_PENDING = 'etut.restorePending.v1';

export function savePendingRestore(data: BackupData, profile: Profile | null, youngestBirthYear: number | null): void {
  const text = serializeBackup(buildBackupFile(data, profile, Date.now(), ''));
  const profileState = profile === null ? null : { createdAt: profile.createdAt, soloOnly: profile.soloOnly };
  kvStore().setItemSync(RESTORE_PENDING, JSON.stringify({ text, profileState, youngestBirthYear }));
}

export function clearPendingRestore(): void {
  const store = kvStore();
  try {
    store.removeItemSync(RESTORE_PENDING);
  } catch {
    // Invalidate the snapshot if deleting the key fails.
    store.setItemSync(RESTORE_PENDING, '');
  }
}

export function recoverPendingRestore(): void {
  try {
    const raw = kvStore().getItemSync(RESTORE_PENDING);
    if (raw === null) return;
    try {
      const { text, profileState, youngestBirthYear } = JSON.parse(raw) as {
        text?: unknown;
        profileState?: { createdAt?: unknown; soloOnly?: unknown } | null;
        youngestBirthYear?: unknown;
      };
      const copy = typeof text === 'string' ? readReplaceUndo(text) : null;
      if (copy === null || !replaceUndoComplete(copy)) return;
      if (youngestBirthYear !== null && (typeof youngestBirthYear !== 'number' || !Number.isInteger(youngestBirthYear))) return;
      let profile: Profile | null = null;
      if (copy.file.profile !== null) {
        const { createdAt, soloOnly } = profileState ?? {};
        if (typeof soloOnly !== 'boolean' || typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return;
        profile = { ...copy.file.profile, createdAt, soloOnly };
      }
      writeBackupData(copy.file);
      storeProfile(profile);
      storeYoungestDeclaredBirthYear(youngestBirthYear);
    } finally {
      clearPendingRestore();
    }
  } catch {
    // A failed recovery must not stop the app from opening.
  }
}
