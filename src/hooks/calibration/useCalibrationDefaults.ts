import { useCallback, useEffect, useState } from 'react';
import { errorMessage, fetchJson } from '@/lib/api';
import type { CalibrationDefaults } from '@/lib/calibrationBoard';

const DEFAULTS_URL = '/backend/calibration/defaults';

/**
 * The one request for the calibration defaults, shared by every tab that mounts: the defaults
 * are the installed backend's and do not change while the page is open. A failed request is
 * forgotten, so the next mount (or a retry) asks again.
 */
let pending: Promise<CalibrationDefaults> | null = null;

function loadDefaults(): Promise<CalibrationDefaults> {
  if (!pending) {
    pending = fetchJson<CalibrationDefaults>(DEFAULTS_URL).then((d) => {
      if (!d || typeof d !== 'object' || !d.settings || !d.board_templates || !Array.isArray(d.presets)) {
        throw new Error('the calibration defaults reply has no settings, board templates or presets');
      }
      return d;
    });
    pending.catch(() => { pending = null; });
  }
  return pending;
}

/**
 * The calibration defaults (`GET /calibration/defaults`): the settings template a new
 * settings.yaml is written from, the custom board templates and the shipped board presets.
 * The GUI keeps no defaults of its own; a control that needs one stays blank until these load.
 * A failure is shown through `error`, never replaced by a built-in value.
 */
export function useCalibrationDefaults() {
  const [defaults, setDefaults] = useState<CalibrationDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    loadDefaults().then(
      (d) => { if (live) { setDefaults(d); setError(null); } },
      (e) => { if (live) setError(`Could not load the calibration defaults: ${errorMessage(e)}`); },
    );
    return () => { live = false; };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { defaults, error, retry };
}
