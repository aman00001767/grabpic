import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { completeDriveRedirect } from '../services/driveAuth';
import LoadingSpinner from '../components/LoadingSpinner';

export default function DriveCallback() {
  const navigate = useNavigate();
  const [error, setError] = useState('');

  useEffect(() => {
    const result = completeDriveRedirect(window.location.hash);
    if (result.error) {
      setError(result.error);
      if (result.returnPath) setTimeout(() => navigate(result.returnPath, { replace: true }), 2500);
      return;
    }
    navigate(result.returnPath || '/dashboard', { replace: true });
  }, [navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      {error ? (
        <p className="text-red-200 text-sm text-center max-w-md">{error}</p>
      ) : (
        <LoadingSpinner size="lg" text="Connecting to Google Drive..." />
      )}
    </div>
  );
}
