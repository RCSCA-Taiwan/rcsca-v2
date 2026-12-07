'use client';

import {useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Correction = {operation_id: string; previous_tracking: string; new_tracking: string; reason: string; created_at: string};

export default function ProductTrackingCorrection({orderId, tracking, editable, refresh}: {
  orderId: string;
  tracking: string;
  editable: boolean;
  refresh: () => Promise<void>;
}) {
  const [history, setHistory] = useState<Correction[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<{id: string; tracking: string; reason: string} | null>(null);

  async function load() {
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_product_tracking_corrections_v2', {p_order: orderId});
      if (error) throw error;
      setHistory(data ?? []);
    } catch {
      setMessage('無法讀取物流單號更正紀錄。');
    }
  }

  async function submit(newTracking: string, reason: string) {
    if (busy || !newTracking || newTracking === tracking || !reason) {
      if (!busy) setMessage('請填寫不同的物流單號及更正原因。');
      return;
    }
    if (request.current?.tracking !== newTracking || request.current.reason !== reason) {
      request.current = {id: crypto.randomUUID(), tracking: newTracking, reason};
    }
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_correct_product_tracking_v2', {
        p_order: orderId, p_operation: request.current.id, p_expected: tracking,
        p_tracking: newTracking, p_reason: reason,
      });
      if (error) {
        setMessage(error.message === 'product_tracking_changed'
          ? '物流單號已變更，請重新核對。' : '無法更正物流單號，請核對訂單狀態。');
        await refresh();
        return;
      }
      await refresh();
    } catch {
      setMessage('連線中斷，可重送相同的更正資料。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details onToggle={event => { if (event.currentTarget.open && history === null) void load(); }}>
      <summary>物流單號更正紀錄</summary>
      {editable && (
        <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          void submit(String(data.get('tracking') ?? '').trim(), String(data.get('reason') ?? '').trim());
        }}>
          <label>更正後物流單號 <input name="tracking" maxLength={180} required /></label>
          <label>更正原因 <textarea name="reason" maxLength={500} required /></label>
          <button type="submit" disabled={busy}>確認更正物流單號</button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
      {history?.length === 0 && <p>目前沒有更正紀錄。</p>}
      {!!history?.length && <ul>{history.map(item => (
        <li key={item.operation_id}>
          {new Date(item.created_at).toLocaleString('zh-TW', {timeZone: 'Asia/Taipei'})} · {item.previous_tracking} → {item.new_tracking} · {item.reason}
        </li>
      ))}</ul>}
    </details>
  );
}
