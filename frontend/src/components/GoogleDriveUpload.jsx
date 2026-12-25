import React, { useEffect, useState } from 'react';
import { uploadFromDrive } from '../services/uploads';
import LoadingSpinner from './LoadingSpinner';
import GoogleDriveIcon from './GoogleDriveIcon';
import {
  DRIVE_SCOPE,
  startDriveRedirect,
  saveDriveToken,
  getDriveToken,
  clearPickerFlag,
  hasPendingPickerFor,
} from '../services/driveAuth';

export { GoogleDriveIcon };
const GOOGLE_CLIENT_ID = import.meta.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_API_KEY = import.meta.env.GOOGLE_API_KEY || '';

const GSI_SRC = 'https://accounts.google.com/gsi/client';
const GAPI_SRC = 'https://apis.google.com/js/api.js';
const BLOCKED_MESSAGE =
  'Google Drive could not load — an ad blocker or privacy extension is likely blocking Google scripts. ' +
  'Pause it for this site (allow accounts.google.com, apis.google.com and docs.google.com) and reload, ' +
  'or paste a Drive folder/photo link above instead.';

// Load a script once; resolves when ready, rejects if blocked (e.g. by an ad blocker).
const scriptPromises = {};
function loadScript(src) {
  if (scriptPromises[src]) return scriptPromises[src];
  scriptPromises[src] = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    const script = existing || document.createElement('script');
    const isLoaded = () =>
      (src === GSI_SRC && window.google?.accounts?.oauth2) || (src === GAPI_SRC && window.gapi);
    if (isLoaded()) return resolve();
    script.addEventListener('load', () => resolve());
    script.addEventListener('error', () => {
      delete scriptPromises[src];
      reject(new Error(`Failed to load ${src}`));
    });
    if (!existing) {
      script.src = src;
      script.async = true;
      document.head.appendChild(script);
    }
    // Some blockers neuter scripts without firing 'error'
    setTimeout(() => (isLoaded() ? resolve() : reject(new Error(`Timed out loading ${src}`))), 10000);
  });
  return scriptPromises[src];
}

export default function GoogleDriveUpload({ eventId, onUploadSuccess, onCancel }) {
  const [driveUrl, setDriveUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [googleReady, setGoogleReady] = useState('loading'); // loading | ready | blocked

  // Handle URL import (folder or file links)
  const handleImportUrl = async (e) => {
    e?.preventDefault();
    if (!driveUrl.trim()) {
      setError('Please paste a Google Drive folder or photo link.');
      return;
    }

    setError('');
    setLoading(true);
    setStatusMessage('Connecting to Google Drive...');

    try {
      setStatusMessage('Downloading photos and extracting AI face embeddings...');
      const res = await uploadFromDrive(eventId, { drive_url: driveUrl.trim() });
      const count = res.count || res.uploaded?.length || 0;
      setStatusMessage(`Successfully imported ${count} photos!`);
      setDriveUrl('');
      onUploadSuccess?.(res);
    } catch (err) {
      console.error(err);
      setError(
        err?.response?.data?.detail ||
        'Failed to import from Google Drive. Please ensure the link is shared with "Anyone with the link".'
      );
    } finally {
      setLoading(false);
      setStatusMessage('');
    }
  };

  // Load Google scripts ahead of time so the OAuth popup can open synchronously
  // inside the click handler (popup blockers reject popups opened after an await).
  useEffect(() => {
    let cancelled = false;
    Promise.all([loadScript(GSI_SRC), loadScript(GAPI_SRC)])
      .then(() => new Promise((resolve, reject) => {
        window.gapi.load('picker', { callback: resolve, onerror: reject, timeout: 10000, ontimeout: reject });
      }))
      .then(() => {
        if (cancelled) return;
        setGoogleReady('ready');
        if (hasPendingPickerFor(eventId)) {
          clearPickerFlag();
          openPicker(getDriveToken().accessToken);
        }
      })
      .catch((err) => {
        console.error('Google Drive scripts failed to load', err);
        if (!cancelled) setGoogleReady('blocked');
      });
    return () => { cancelled = true; };
  }, []);

  const openPicker = (accessToken) => {
    try {
      // Photos only: with the drive.file scope we can read picked files but not
      // the contents of a picked folder, so folders are browsable, not selectable.
      const photosView = new window.google.picker.DocsView(window.google.picker.ViewId.DOCS_IMAGES)
        .setMimeTypes('image/jpeg,image/png,image/webp')
        .setIncludeFolders(true)
        .setSelectFolderEnabled(false);

      const appId = GOOGLE_CLIENT_ID ? GOOGLE_CLIENT_ID.split('-')[0] : '';
      const origin = window.location.protocol + '//' + window.location.host;

      let builder = new window.google.picker.PickerBuilder()
        .enableFeature(window.google.picker.Feature.MULTISELECT_ENABLED)
        .addView(photosView)
        .setTitle('Select event photos (Ctrl/Shift-click to select many)')
        .setOAuthToken(accessToken)
        .setOrigin(origin);

      if (appId) builder = builder.setAppId(appId);
      if (GOOGLE_API_KEY) builder = builder.setDeveloperKey(GOOGLE_API_KEY);

      const picker = builder
        .setCallback(async (data) => {
          if (data.action !== window.google.picker.Action.PICKED) return;
          const fileIds = (data.docs || []).map((d) => d.id);
          if (!fileIds.length) return;

          setLoading(true);
          setStatusMessage(`Importing ${fileIds.length} item(s) from your Google Drive...`);
          try {
            const res = await uploadFromDrive(eventId, {
              file_ids: fileIds,
              access_token: accessToken,
            });
            const count = res.count || res.uploaded?.length || 0;
            setStatusMessage(`Imported ${count} photos!`);
            onUploadSuccess?.(res);
          } catch (err) {
            setError(err?.response?.data?.detail || 'Failed to import selected files from Google Drive');
          } finally {
            setLoading(false);
            setStatusMessage('');
          }
        })
        .build();

      picker.setVisible(true);
    } catch (pErr) {
      console.error(pErr);
      setError(
        'Google Picker could not load. Make sure "Google Picker API" is enabled in GCP and GOOGLE_API_KEY is set in .env. You can also paste your folder link above!'
      );
    }
  };

  // Handle interactive Google Drive Picker
  const handleOpenPicker = () => {
    setError('');

    if (!GOOGLE_CLIENT_ID) {
      setError(
        'Google Client ID is not configured (GOOGLE_CLIENT_ID). You can import directly by pasting your Google Drive folder or photo link above!'
      );
      return;
    }

    if (googleReady === 'loading') {
      setError('Google Drive is still loading. Please try again in a moment.');
      return;
    }

    if (googleReady === 'blocked' || !window.google?.picker) {
      setError(BLOCKED_MESSAGE);
      return;
    }

    // Reuse a token from earlier in this session (popup or redirect)
    const cached = getDriveToken();
    if (cached) {
      openPicker(cached.accessToken);
      return;
    }

    // Sign-in script blocked: a same-tab redirect still works
    if (!window.google?.accounts?.oauth2) {
      setStatusMessage('Redirecting to Google...');
      startDriveRedirect(eventId);
      return;
    }

    try {
      const tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: DRIVE_SCOPE,
        callback: (tokenResponse) => {
          if (tokenResponse.error) {
            setError(`Google authorization error: ${tokenResponse.error}`);
            return;
          }
          saveDriveToken(tokenResponse.access_token, tokenResponse.expires_in, eventId);
          openPicker(tokenResponse.access_token);
        },
        error_callback: (err) => {
          if (err?.type === 'popup_failed_to_open') {
            // Popup blocked (ad blocker / browser setting): fall back to a full-page redirect
            startDriveRedirect(eventId);
          } else if (err?.type !== 'popup_closed') {
            setError('Google authorization failed. Please try again or paste a Drive link above.');
          }
        },
      });

      tokenClient.requestAccessToken({ prompt: '' });
    } catch (err) {
      console.error(err);
      setError('Could not initialize Google Drive Picker. Please use the link import option above.');
    }
  };

  return (
    <div className="editorial-card p-6 sm:p-8 space-y-6 border border-outline-variant bg-surface relative">
      {/* Header */}
      <div className="flex items-start justify-between border-b border-outline-variant pb-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-surface-container border border-outline-variant rounded">
            <GoogleDriveIcon className="w-6 h-6" />
          </div>
          <div>
            <h3 className="font-display text-xl text-sand flex items-center gap-2">
              Import from Google Drive
            </h3>
            <p className="font-sans text-xs text-muted mt-0.5">
              Import event photo albums or individual images directly into this event
            </p>
          </div>
        </div>

        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="text-muted hover:text-sand text-xs font-space uppercase tracking-wider transition-colors px-2 py-1 border border-transparent hover:border-outline-variant"
          >
            Cancel
          </button>
        )}
      </div>

      {/* Primary Method: Paste Shared Link */}
      <form onSubmit={handleImportUrl} className="space-y-4">
        <div>
          <label className="block font-space text-xs uppercase tracking-wider text-ochre mb-2 font-semibold">
            Google Drive Folder or Photo Link
          </label>
          <div className="relative">
            <input
              type="text"
              value={driveUrl}
              onChange={(e) => setDriveUrl(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/1ABC... or file link"
              disabled={loading}
              className="input-field w-full pr-24 font-mono text-xs text-sand placeholder:text-muted/60"
            />
            {driveUrl && !loading && (
              <button
                type="button"
                onClick={() => setDriveUrl('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-sand text-xs font-space px-2 py-0.5"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Sharing instructions helper */}
        <div className="p-3 bg-surface-container border border-outline-variant flex items-start gap-2.5 text-xs text-muted leading-relaxed">
          <svg className="w-4 h-4 text-ochre flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z" />
          </svg>
          <div>
            <span className="text-sand font-medium">Quick tip:</span> In Google Drive, right-click your folder or photo, click <strong className="text-ochre">Share</strong>, and set General access to <strong className="text-sand">"Anyone with the link"</strong> (Viewer). GrabPic will automatically extract all photos and generate AI face embeddings.
          </div>
        </div>

        {/* Error message */}
        {error && (
          <div className="p-3 bg-red-950/40 border border-red-800/60 text-red-200 text-xs font-sans flex items-start gap-2">
            <svg className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z" />
            </svg>
            <span>{error}</span>
          </div>
        )}

        {/* Progress status */}
        {loading && (
          <div className="py-4 text-center space-y-2">
            <LoadingSpinner size="md" text={statusMessage || 'Processing Google Drive photos...'} />
            <p className="font-space text-[11px] uppercase tracking-wider text-muted">
              InsightFace AI is indexing faces in parallel
            </p>
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center gap-3 pt-2">
          <button
            type="submit"
            disabled={loading || !driveUrl.trim()}
            className="btn-primary w-full sm:w-auto flex-1 flex items-center justify-center gap-2"
          >
            <GoogleDriveIcon className="w-4 h-4" />
            <span>{loading ? 'Importing Photos...' : 'Import from Drive Link'}</span>
          </button>

          {/* Interactive Picker Button */}
          <button
            type="button"
            onClick={handleOpenPicker}
            disabled={loading}
            className="btn-secondary w-full sm:w-auto flex items-center justify-center gap-2"
            title={googleReady === 'blocked' ? 'Google scripts are blocked by an extension' : 'Pick individual photos from your Google Drive'}
          >
            <GoogleDriveIcon className="w-4 h-4" />
            <span>Browse Google Drive</span>
          </button>
        </div>
        <p className="font-sans text-[11px] text-muted text-center">
          Browse lets you pick individual photos. To import a whole folder, paste its share link above.
        </p>
      </form>
    </div>
  );
}
