// Full-page OAuth redirect for Google Drive access.
// Used when the GIS popup is blocked (ad blockers / popup blockers), since a
// same-tab redirect can't be blocked the way a popup can.

const GOOGLE_CLIENT_ID = import.meta.env.GOOGLE_CLIENT_ID || '';
// drive.file is a non-sensitive scope: the app can only read files the user
// explicitly picks in the Google Picker, so the app can be published to any
// Google user without restricted-scope verification.
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_CALLBACK_PATH = '/drive-callback';

const PENDING_KEY = 'grabpic_drive_pending'; // { state, returnPath, eventId }
const TOKEN_KEY = 'grabpic_drive_token'; // { accessToken, expiresAt, eventId }

export function startDriveRedirect(eventId) {
  const state = crypto.getRandomValues(new Uint32Array(4)).join('-');
  sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({ state, eventId, returnPath: window.location.pathname })
  );
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: `${window.location.origin}${DRIVE_CALLBACK_PATH}`,
    response_type: 'token',
    scope: DRIVE_SCOPE,
    include_granted_scopes: 'true',
    state,
  });
  window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}

// Called on /drive-callback. Returns { returnPath } on success, or { error }.
export function completeDriveRedirect(hash) {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  let pending = null;
  try {
    pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
  } catch {
    pending = null;
  }
  sessionStorage.removeItem(PENDING_KEY);

  if (!pending) return { error: 'No Google Drive sign-in was in progress.' };
  if (params.get('error')) {
    return { error: `Google authorization error: ${params.get('error')}`, returnPath: pending.returnPath };
  }
  if (params.get('state') !== pending.state) {
    return { error: 'Google sign-in could not be verified. Please try again.', returnPath: pending.returnPath };
  }
  const accessToken = params.get('access_token');
  if (!accessToken) return { error: 'Google did not return an access token.', returnPath: pending.returnPath };

  const expiresIn = Number(params.get('expires_in') || 3600);
  sessionStorage.setItem(
    TOKEN_KEY,
    JSON.stringify({
      accessToken,
      expiresAt: Date.now() + (expiresIn - 60) * 1000,
      eventId: pending.eventId,
      openPicker: true,
    })
  );
  return { returnPath: pending.returnPath };
}

export function saveDriveToken(accessToken, expiresIn, eventId) {
  sessionStorage.setItem(
    TOKEN_KEY,
    JSON.stringify({ accessToken, expiresAt: Date.now() + (Number(expiresIn || 3600) - 60) * 1000, eventId })
  );
}

// Returns a still-valid token (or null). `openPicker` is true right after a redirect.
export function getDriveToken() {
  try {
    const t = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
    if (t && t.expiresAt > Date.now()) return t;
  } catch {
    /* ignore */
  }
  sessionStorage.removeItem(TOKEN_KEY);
  return null;
}

export function clearPickerFlag() {
  const t = getDriveToken();
  if (t?.openPicker) sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ ...t, openPicker: false }));
}

export function hasPendingPickerFor(eventId) {
  const t = getDriveToken();
  return Boolean(t?.openPicker && String(t.eventId) === String(eventId));
}
