'use client';

import {useEffect, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Booking = {issuance_id: string; request_id: string; requested_at: string; status: string; title: string; checkout_on: string | null};
const labels: Record<string, string> = {pending: '待回覆', confirmed: '已確認', declined: '已婉拒', withdrawn: '已撤回'};
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei'});

const day = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeZone: 'Asia/Taipei'});

export default function ServiceBookingQueue() {
  const [allowed, setAllowed] = useState(false);
  const [rows, setRows] = useState<Booking[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    async function check() {
      try {
        const {data, error} = await getFulfillmentClient().rpc('partner_service_redemption_preview_v2');
        if (active && !error) setAllowed(data === true);
      } catch {
        if (active) setAllowed(false);
      }
    }
    void check();
    return () => { active = false; };
  }, []);

  async function refresh() {
    const {data, error} = await getFulfillmentClient().rpc('partner_service_booking_stays_v2');
    if (error) throw error;
    setRows(data ?? []);
  }

  async function run(row?: Booking, decision?: 'confirmed' | 'declined') {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (row && decision) {
        const {error} = await getFulfillmentClient().rpc('partner_decide_service_booking_v2', {
          p_issuance: row.issuance_id, p_request: row.request_id, p_decision: decision,
        });
        if (error) throw error;
        setMessage('已更新預約結果。');
      }
      await refresh();
    } catch {
      setMessage('無法確認預約狀態，請重新查詢。');
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) return null;
  return (
    <section className="portalCard">
      <h2>服務預約驗收</h2>
      <button type="button" disabled={busy} onClick={() => void run()}>查詢預約</button>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>目前沒有預約。</p>}
      {rows?.map(row => (
        <article key={row.request_id}>
          <h3>{row.title}</h3>
          <p>{row.checkout_on ? `入住 ${day.format(new Date(row.requested_at))} · 退房 ${row.checkout_on}` : time.format(new Date(row.requested_at))} · {labels[row.status]}</p>
          {row.status === 'pending' && (
            <>
              <button type="button" disabled={busy} onClick={() => void run(row, 'confirmed')}>確認時段</button>
              <button type="button" disabled={busy} onClick={() => void run(row, 'declined')}>婉拒</button>
            </>
          )}
        </article>
      ))}
    </section>
  );
}
