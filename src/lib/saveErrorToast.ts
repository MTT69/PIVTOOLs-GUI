/**
 * The toast of a failed config save, for the auto-saving settings that have no error line of
 * their own. Every failed save must be seen: the backend refuses a change it cannot validate
 * and writes nothing, so a failure left in the console has the user believing it saved.
 */

import { toast } from '@/components/ui/use-toast';
import { onConfigRefused } from '@/lib/api';

/** The open toast of each setting, so a later save of the same setting can close it. */
const openToasts = new Map<string, { dismiss: () => void }>();

/**
 * The text of the last refusal of config.yaml on disk. The page replaces the tabs with that
 * text whenever any route answers with it (`fetchJson` tells its listeners before the save's
 * catch runs), so a save that failed with exactly it gets no toast repeating it.
 */
let fileRefusalText: string | null = null;
onConfigRefused((refusal) => {
  fileRefusalText = refusal.text;
});

/**
 * Show that `setting` was not saved, with `message` as `saveErrorText` built it (a refused
 * config: one line per problem and the manual link). The toast stays open until the user
 * closes it or `clearSaveError(setting)` runs, because the lines are what the user needs to
 * fix the setting. A second failure of the same setting replaces the first toast. A failure
 * that is the refusal of config.yaml on disk is shown by the page's refusal view, not here.
 */
export function toastSaveError(setting: string, message: string): void {
  if (message === fileRefusalText) return;
  showUntilClosed(setting, `${setting} not saved`, message);
}

/**
 * Show that `setting` saved but the backend's reply could not be read (it broke the response
 * contract), with why: the page may hold old values until it is reloaded. Closed like a save
 * error, by the user or by the setting's next successful save.
 */
export function toastReplyError(setting: string, message: string): void {
  showUntilClosed(
    setting,
    `${setting} saved, but the reply could not be read`,
    `This page may show old values until it is reloaded. ${message}`,
  );
}

function showUntilClosed(setting: string, title: string, description: string): void {
  openToasts.get(setting)?.dismiss();
  openToasts.set(setting, toast({ title, description, variant: 'destructive', duration: Infinity }));
}

/** Close the toast of `setting` once it has saved: what it said is no longer true. */
export function clearSaveError(setting: string): void {
  openToasts.get(setting)?.dismiss();
  openToasts.delete(setting);
}
