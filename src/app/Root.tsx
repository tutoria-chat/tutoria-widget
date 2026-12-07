/**
 * Mode switch for the widget entry point.
 *
 * - UP Business Game (up_api_key): its own assistant chat.
 * - Everything else is the companion app: students, and staff (professor agent
 *   by default + test mode), whether they arrive by matrícula, direct login, the
 *   dashboard buttons (auth_token) or old professor-agent links.
 */
import React, { useMemo } from 'react';
import CompanionApp from './CompanionApp';
import UpBusinessChat from '../components/UpBusinessChat';

export default function Root({ apiBaseUrl }: { apiBaseUrl?: string }) {
  const isUpBusiness = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return !!new URLSearchParams(window.location.search).get('up_api_key');
  }, []);

  return isUpBusiness ? <UpBusinessChat apiBaseUrl={apiBaseUrl} /> : <CompanionApp apiBaseUrl={apiBaseUrl} />;
}
