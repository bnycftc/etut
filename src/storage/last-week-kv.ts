/**
 * The week whose "Geçen haftan" card the student closed (domain/last-week.ts), as its Monday. This
 * phone only: not in the backup file. Cleared with every other key by "Tüm verileri sil"
 * (kv.ts wipeKeyValueStore → Storage.clearSync).
 */

import Storage from 'expo-sqlite/kv-store';

import type { DayKey } from '../domain/istanbul-day';

const KEY = 'etut.lastWeekClosed.v1';

/** `null` = none closed yet. */
export function loadClosedWeek(): DayKey | null {
  return Storage.getItemSync(KEY);
}

export function storeClosedWeek(weekStart: DayKey): void {
  Storage.setItemSync(KEY, weekStart);
}
