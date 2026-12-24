'use client';

import { useState } from 'react';
import { getFulfillmentClient } from '../../lib/reward-fulfillment-api';

export default function PreissuedServiceCredential({ issuanceId }: { issuanceId: string }) {
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function reveal() {
    if (busy || !window.confirm('顯示後須由協會向業者查核憑證狀態，才能處理取消與退點。確定顯示？')) return;
    setBusy(true);
    setMessage('');
    try {
      const { data, error } = await getFulfillmentClient().rpc('member_reveal_preissued_service_credential_v2', {
        p_issuance: issuanceId,
      });
      if (error || !data) {
        setMessage('目前無法顯示業者憑證，請重新查詢服務券。');
      } else {
        setCode(data);
      }
    } catch {
      setMessage('目前無法顯示業者憑證，請重新查詢服務券。');
    } finally {
      setBusy(false);
    }
  }

  return <div>
    {code ? <>
      <p>業者憑證 <code style={{ overflowWrap: 'anywhere' }}>{code}</code></p>
      <button type="button" onClick={() => setCode(null)}>隱藏業者憑證</button>
    </> : <button type="button" disabled={busy} onClick={() => void reveal()}>顯示業者憑證</button>}
    {message && <p role="status">{message}</p>}
  </div>;
}
