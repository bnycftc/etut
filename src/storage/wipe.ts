import Storage from 'expo-sqlite/kv-store';

import { REAL_DB_FILE, selectDatabaseFile, wipeDatabase } from './db';
import { exitDemo, isDemo } from './demo';
import { wipeKeyValueStore } from './kv';
import { setDemoFlag } from './kv-store';

const WIPE_PENDING = 'etut.wipePending.v1';

function finishWipe(): void {
  wipeDatabase();
  wipeKeyValueStore();
}

/** A wipe that failed must not run by itself later, over records added since. */
function dropPendingWipe(): void {
  try {
    Storage.removeItemSync(WIPE_PENDING);
  } catch {
    // The error of the wipe is the one to report.
  }
}

/** Finish a real wipe the app was closed in, before opening the student's data. Never throws. */
export function recoverPendingWipe(): void {
  try {
    if (Storage.getItemSync(WIPE_PENDING) !== '1') return;
    if (isDemo()) setDemoFlag(false);
    selectDatabaseFile(REAL_DB_FILE);
    finishWipe();
  } catch {
    // A failed wipe must not stop the app from opening.
    dropPendingWipe();
  }
}

/**
 * "Tüm verileri sil": sessions, mock exams, profile and the running timer. In demo mode it deletes
 * the example data only (leaves demo mode); the student's own data is not touched.
 */
export function wipeAllData(): void {
  if (isDemo()) {
    exitDemo();
    return;
  }
  Storage.setItemSync(WIPE_PENDING, '1');
  try {
    finishWipe();
  } catch (error) {
    dropPendingWipe();
    throw error;
  }
}
