'use client';

import {useEffect, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Issuance = {
  issuance_id: string;
  title: string;
  points: number;
  status: string;
  valid_until: string | null;
  refunded_points: number | null;
  points_expires_at: string | null;
  cancelled_at: string | null;
};

const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei',
});

const labels: Record<string, string> = {issued: '已發券', redeemed: '已核銷', cancelled: '已取消', expired: '已到期'};

export default function ServiceVoucherIssuances() {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const [rows, setRows] = useState<Issuance[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function loadRows() {
    const {data, error} = await getFulfillmentClient().rpc('admin_enterprise_service_issuance_details_v2');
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
      const {data, error} = await getFulfillmentClient().rpc('admin_cancel_service_issuance_receipt_v2', {p_issuance: id});
      if (error || !data?.[0]) throw error ?? new Error('Cancellation receipt unavailable');
      const receipt = data[0];
      setRows(current => current?.map(row => row.issuance_id === id ? {...row, ...receipt, status: 'cancelled'} : row) ?? null);
      setMessage('服務券已取消，共享點已退回。');
    } catch (error) {
      const code = (error as { message?: string })?.message;
      setMessage(code === 'preissued_service_credential_already_revealed'
        ? '會員已查看業者憑證，請先向業者查核憑證狀態。'
        : '取消結果未確認，請重新查詢發券紀錄。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="portalCard" aria-labelledby="service-voucher-issuances" style={{overflowWrap: 'anywhere'}}>
      <h2 id="service-voucher-issuances">服務券發券紀錄</h2>
      <button type="button" disabled={!ready || busy} onClick={() => void refresh()}>查詢發券紀錄</button>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>目前沒有發券紀錄。</p>}
      {rows?.map(row => (
        <article key={row.issuance_id}>
          <h3>{row.title}</h3>
          <p>{labels[row.status] ?? row.status} · {row.points} 點{row.valid_until && ` · 有效至 ${row.valid_until}`}</p>
          <p>發券編號 {row.issuance_id}</p>
          {row.refunded_points !== null && row.points_expires_at && row.cancelled_at && (
            <dl>
              <dt>退回共享點</dt><dd>{row.refunded_points} 點</dd>
              <dt>共享點原效期</dt><dd>{taipeiTime.format(new Date(row.points_expires_at))}</dd>
              <dt>作廢時間</dt><dd>{taipeiTime.format(new Date(row.cancelled_at))}</dd>
            </dl>
          )}
          {row.status === 'issued' && (
            <button type="button" disabled={busy} onClick={() => void cancel(row.issuance_id)}>取消服務券</button>
          )}
        </article>
      ))}
    </section>
  );
}
