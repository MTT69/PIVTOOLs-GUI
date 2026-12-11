/**
 * The one way to call the Flask backend for JSON.
 *
 * Every backend failure under `/backend/` is JSON (`pivtools_gui/errors.py`):
 * `{ success: false, error: "<message>" }` with the real HTTP status. These
 * helpers check `res.ok` BEFORE parsing, so a non-2xx never surfaces as
 * `SyntaxError: Unexpected token '<'` — the backend's own message is thrown.
 *
 * Never call `fetch(...).json()` directly for a backend route; use these.
 *
 * Known debt: a 2xx body with `success: false` is returned, not thrown, because
 * many routes report expected failures (board not detected, invalid config)
 * that way at HTTP 200. Components therefore have two error paths: `catch`
 * for non-2xx and `if (!data.success)` for 200. Once the backend envelopes are
 * normalised to real status codes, make `fetchJson` throw on `success: false`
 * and delete the per-component checks.
 */

export class ApiError extends Error {
  readonly status: number;
  /** The parsed JSON error body, or null when the response was not JSON. Lets a caller branch on a machine-readable field such as `status`. */
  readonly body: Record<string, unknown> | null;

  constructor(message: string, status: number, body: Record<string, unknown> | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

const ERROR_BODY_PREVIEW_CHARS = 120;

/** Build the ApiError for a non-2xx response: the JSON `error` as message (else status + a text snippet), and the parsed body. */
async function readError(res: Response): Promise<ApiError> {
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    // Not JSON — a proxy page or a plain-text failure. Fall through.
  }
  if (body && typeof body.error === "string" && body.error) {
    return new ApiError(body.error, res.status, body);
  }
  const snippet = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const head = snippet.slice(0, ERROR_BODY_PREVIEW_CHARS);
  const message = head ? `${res.status} ${res.statusText}: ${head}` : `${res.status} ${res.statusText}`;
  return new ApiError(message, res.status, body);
}

/** The `status` of a config refusal body, distinct from a dead backend (which answers no JSON). */
export const CONFIG_REFUSED = "CONFIG_REFUSED";

/** The HTTP status a refusal of config.yaml ON DISK answers with, from any route (a refused change answers 400). */
export const REFUSED_FILE_STATUS = 503;

/** One problem the config schema found. `hint` is "" when there is none. */
export interface ConfigIssue {
  path: string;
  message: string;
  hint: string;
}

/** A refused config.yaml: the backend's text (header, one line per issue, manual link, clean-config line) and its issues. */
export interface ConfigRefusal {
  text: string;
  issues: ConfigIssue[];
}

/**
 * The refusal body `e` carries when it answered with `httpStatus`, else null: the one reader of
 * a CONFIG_REFUSED body, for config.yaml and a calibration settings.yaml alike. `settingsFile` is
 * the body's `settings_file`, present only on a settings.yaml refusal.
 */
function refusalOf(e: unknown, httpStatus: number): (ConfigRefusal & { settingsFile?: string }) | null {
  if (!(e instanceof ApiError) || e.status !== httpStatus || !e.body) return null;
  const { status, text, issues, settings_file } = e.body;
  if (status !== CONFIG_REFUSED || typeof text !== "string" || !Array.isArray(issues)) return null;
  const refusal = { text, issues: issues as ConfigIssue[] };
  return typeof settings_file === "string" ? { ...refusal, settingsFile: settings_file } : refusal;
}

/** The refusal of config.yaml on disk that `e` carries, or null when `e` is anything else (a refused change included). */
export function refusedFileOf(e: unknown): ConfigRefusal | null {
  return refusalOf(e, REFUSED_FILE_STATUS);
}

/**
 * The HTTP status a refusal of a calibration source's settings.yaml ON DISK answers with,
 * from any calibration route of that source (a refused save answers 400). Not 503, which
 * is config.yaml's: the rest of the backend still answers.
 */
export const REFUSED_SETTINGS_FILE_STATUS = 422;

/** A refused calibration settings.yaml: the refusal, and the file's path (`settings_file`). */
export interface SettingsFileRefusal extends ConfigRefusal {
  settingsFile: string;
}

/** HTTP 400: a refused change, which wrote nothing (config.yaml's and a settings.yaml's alike). */
const REFUSED_CHANGE_STATUS = 400;

/** The settings.yaml refusal `e` carries when it answered with `httpStatus`, else null (a config.yaml refusal included). */
function settingsRefusalOf(e: unknown, httpStatus: number): SettingsFileRefusal | null {
  const refusal = refusalOf(e, httpStatus);
  return refusal?.settingsFile === undefined ? null : { ...refusal, settingsFile: refusal.settingsFile };
}

/** The refusal of a calibration settings.yaml on disk that `e` carries, or null (a refused save included). */
export function refusedSettingsFileOf(e: unknown): SettingsFileRefusal | null {
  return settingsRefusalOf(e, REFUSED_SETTINGS_FILE_STATUS);
}

/**
 * The refusal of a calibration settings change that `e` carries, or null. The file is unchanged,
 * so a control showing the refused value goes back to what the file holds.
 */
export function refusedSettingsSaveOf(e: unknown): SettingsFileRefusal | null {
  return settingsRefusalOf(e, REFUSED_CHANGE_STATUS);
}

type ConfigRefusedListener = (refusal: ConfigRefusal) => void;
const configRefusedListeners = new Set<ConfigRefusedListener>();

/**
 * Hear every backend answer saying config.yaml on disk is refused, whichever route
 * gave it (the file can break while the page is open). Returns the unsubscribe.
 */
export function onConfigRefused(listener: ConfigRefusedListener): () => void {
  configRefusedListeners.add(listener);
  return () => {
    configRefusedListeners.delete(listener);
  };
}

/**
 * GET (or any `init.method`) a backend route and return its parsed JSON body. Throws `ApiError`
 * on non-2xx; a refused config.yaml also reaches `onConfigRefused` listeners first.
 */
export async function fetchJson<T = any>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: { Accept: "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const error = await readError(res);
    const refusal = refusedFileOf(error);
    if (refusal) configRefusedListeners.forEach((listener) => listener(refusal));
    throw error;
  }
  return res.json() as Promise<T>;
}

/** POST a JSON body to a backend route and return its parsed JSON body. Throws `ApiError` on non-2xx. */
export function postJson<T = any>(input: string, body: unknown, init?: RequestInit): Promise<T> {
  return fetchJson<T>(input, {
    ...init,
    method: init?.method ?? "POST",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    body: JSON.stringify(body),
  });
}

/**
 * The `error` of a backend answer that did not succeed (a refusal at HTTP 200, a failed job).
 * Every such answer names its reason there, so one without it is the route's fault and is
 * never given an invented reason: this throws `"<answered> without an error"`, where
 * `answered` names the route and what it answered (e.g. "generate_model answered success false").
 */
export function backendError(error: unknown, answered: string): string {
  if (typeof error !== "string" || error === "") {
    throw new Error(`${answered} without an error`);
  }
  return error;
}

/** Normalise anything thrown into a user-facing string. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return String(e);
}

/**
 * What a failed config save says, the one formatter every save's failure goes through
 * (`npm run check:save-errors` checks that). A refused config
 * (`{status: "CONFIG_REFUSED", issues, text}`) shows its `text`, one line per issue;
 * any other failure its message.
 */
export function saveErrorText(e: unknown): string {
  if (e instanceof ApiError && e.body?.status === CONFIG_REFUSED && typeof e.body.text === "string") {
    return e.body.text;
  }
  return errorMessage(e);
}
