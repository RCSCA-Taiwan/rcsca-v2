'use client';

import {useEffect, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Order = {order_id: string; title: string; status: string};
type Report = {order_id: string; report_id: string; reported_amount: number; outcome: string; note: string | null};
type Request = {p_order: string; p_request: string; p_amount: number; p_transferred_at: string; p_suffix: string};
const labels: Record<string, string> = {pending: '待核對', matched: '核對相符', mismatch: '核對不符'};

export default function GroupBuyPaymentPreview({orders}: {orders: Order[]}) {
  const [reports, setReports] = useState<Report[] | null>(null);
  const [pending, setPending] = useState<Request | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function refresh() {
    const {data, error} = await getFulfillmentClient().rpc('my_group_buy_preview_payment_reports_v2');
    if (error) throw error;
    setReports(data ?? []);
  }

  useEffect(() => { void refresh().catch(() => setMessage('暫時無法查詢回報紀錄。')); }, []);

  async function submit(fields?: FormData) {
    if (busy) return;
    const payload = pending ?? (fields && {
      p_order: String(fields.get('order')), p_request: crypto.randomUUID(),
      p_amount: Number(fields.get('amount')), p_transferred_at: String(fields.get('transferred')) + ':00+08:00',
      p_suffix: String(fields.get('suffix')),
    });
    if (!payload) return;
    setPending(payload);
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_report_group_buy_preview_payment_v2', payload);
      if (error) {
        if (error.code === 'P0001') setPending(null);
        setMessage(error.message === 'invalid_group_buy_payment_report'
          ? '請確認金額、時間及測試末五碼。' : '回報未確認，請查看最新紀錄。');
      } else if (data) {
        setPending(null);
        setMessage('測試付款回報已送出，等待人工核對。');
      }
      await refresh();
    } catch {
      setMessage('連線中斷，請重新查詢或重試原回報。');
    } finally {
      setBusy(false);
    }
  }

  const eligible = (reports ? orders : []).filter(order => {
    const report = reports?.find(entry => entry.order_id === order.order_id);
    return order.status === 'reserved' && (!report || report.outcome === 'mismatch');
  });

  return (
    <section className="portalCard">
      <h2>付款回報驗收</h2>
      <p>請使用合成資料，請勿轉帳。</p>
      <button type="button" disabled={busy} onClick={() => void refresh().catch(() => setMessage('無法更新回報紀錄。'))}>重新查詢</button>
      {message && <p role="status">{message}</p>}
      {eligible.length > 0 && !pending && <form onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault(); void submit(new FormData(event.currentTarget));
      }}>
        <label>驗收單 <select name="order" required>{eligible.map(order => (
          <option key={order.order_id} value={order.order_id}>{order.title} · {order.order_id.slice(0,8)}</option>
        ))}</select></label>
        <label>測試金額 <input name="amount" type="number" min="0.01" max="999999999999.99" step="0.01" required /></label>
        <label>測試匯款時間（台灣時間） <input name="transferred" type="datetime-local" required /></label>
        <label>測試末五碼 <input name="suffix" inputMode="numeric" pattern="[0-9]{5}" maxLength={5} required /></label>
        <button type="submit" disabled={busy}>送出測試回報</button>
      </form>}
      {pending && <button type="button" onClick={() => void submit()} disabled={busy}>重試原回報</button>}
      <ul>{reports?.map(report => <li key={report.report_id}>
        驗收單 {report.order_id.slice(0,8)} · NT$ {report.reported_amount} · {labels[report.outcome]}
        {report.note && <p>{report.note}</p>}
      </li>)}</ul>
    </section>
  );
}
