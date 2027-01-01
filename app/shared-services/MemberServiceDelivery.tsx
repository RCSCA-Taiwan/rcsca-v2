'use client';

import { useState, type FormEvent } from 'react';
import { getFulfillmentClient } from '../../lib/reward-fulfillment-api';

const statuses: Record<string, string> = {
  pending: '待會員確認履約',
  confirmed: '會員已確認履約',
  disputed: '爭議處理中',
  resolved: '爭議已處理',
};

export default function MemberServiceDelivery({
  issuanceId, status, resolution, refreshing, onChange, onAccessDenied,
}: {
  issuanceId: string;
  status: string;
  resolution: string | null;
  refreshing: boolean;
  onChange: () => Promise<void>;
  onAccessDenied: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savedStatus, setSavedStatus] = useState<string | null>(null);
  const disabled = busy || refreshing || savedStatus === status;
  const [message, setMessage] = useState('');

  async function record(note: string | null) {
    if (disabled) return;
    setBusy(true);
    setMessage('');
    try {
      const { error, status: responseStatus } = await getFulfillmentClient().rpc('member_record_service_delivery_v2', {
        p_issuance: issuanceId, p_dispute_note: note,
      });
      if (error && (responseStatus === 401 || responseStatus === 403 || error.code === '42501'
        || ['login_required', 'active_member_required'].includes(error.message))) {
        onAccessDenied();
        return;
      }
      if (error) throw error;
      setEditing(false);
      setSavedStatus(status);
      await onChange();
    } catch {
      setMessage('無法儲存履約回報，請重新查詢服務券。');
    } finally {
      setBusy(false);
    }
  }

  function dispute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = String(new FormData(event.currentTarget).get('dispute') ?? '').trim();
    if (note) void record(note);
  }

  return <div>
    <p>{statuses[status]}</p>
    {!refreshing && resolution && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>協會處理結果：{resolution}</p>}
    {status === 'pending' && <button type="button" disabled={disabled} onClick={() => void record(null)}>確認已收到服務</button>}
    {(status === 'pending' || status === 'confirmed') && <>
      <button type="button" aria-expanded={editing} disabled={disabled} onClick={() => setEditing(current => !current)}>回報履約爭議</button>
      {editing && <form onSubmit={dispute}>
        <label>爭議說明<textarea name="dispute" required maxLength={2000} disabled={busy}/></label>
        <button disabled={disabled}>送出履約爭議</button>
      </form>}
    </>}
    {savedStatus === status && <p role="status">已送出履約回報，請重新查詢服務券以確認最新狀態。</p>}
    {message && <p role="status">{message}</p>}
  </div>;
}
