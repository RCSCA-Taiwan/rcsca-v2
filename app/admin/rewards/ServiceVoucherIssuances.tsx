'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Issuance = {issuance_id: string; title: string; points: number; status: string; valid_until: string | null};

const labels: Record<string, string> = {issued: '已發券', redeemed: '已核銷', cancelled: '已取消', expired: '已到期'};

export default function ServiceVoucherIssuances() {
  const [rows, setRows] = useState<Issuance[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function loadRows() {
    const {data, error} = await getFulfillmentClient().rpc('admin_enterprise_service_issuances_v2');
    if (error) throw error;
    setRows(data ?? []);
  }

  async function refresh() {
    setBusy(true);
    setMessage('');
    try {
      await loadRows();
    } catch {
      setRows(null);
      setMessage('無法讀取發券紀錄。');
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    if (busy || !window.confirm('確定作廢此服務券並退回原效期共享點？')) return;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_cancel_enterprise_service_issuance_v2', {p_issuance: id});
      if (error) throw error;
      setRows(current => current?.map(row => row.issuance_id === id ? {...row, status: 'cancelled'} : row) ?? null);
      setMessage('服務券已取消，共享點已退回。');
    } catch {
      setMessage('取消結果未確認，請重新查詢發券紀錄。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="portalCard">
      <h2>服務券發券紀錄</h2>
      <button type="button" disabled={busy} onClick={() => void refresh()}>查詢發券紀錄</button>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>目前沒有發券紀錄。</p>}
      {rows?.map(row => (
        <article key={row.issuance_id}>
          <h3>{row.title}</h3>
          <p>{labels[row.status] ?? row.status} · {row.points} 點{row.valid_until && ` · 有效至 ${row.valid_until}`}</p>
          <p>發券編號 {row.issuance_id}</p>
          {row.status === 'issued' && (
            <button type="button" disabled={busy} onClick={() => void cancel(row.issuance_id)}>取消服務券</button>
          )}
        </article>
      ))}
    </section>
  );
}
