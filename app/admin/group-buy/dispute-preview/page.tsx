'use client';

import {useState} from 'react';
import SiteHeader from '../../../SiteHeader';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Dispute = {order_id: string; title: string; category: string; details: string; outcome: string; resolution: string | null};
const categories: Record<string, string> = {not_received: '未收到', damaged: '商品損壞', wrong_item: '收到的商品有誤', other: '其他'};
const outcomes: Record<string, string> = {pending: '待處理', upheld: '成立', dismissed: '不成立'};

export default function GroupBuyDisputePreview() {
  const [rows, setRows] = useState<Dispute[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(orderId?: string, fields?: FormData) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      if (orderId && fields) {
        const {error} = await client.rpc('admin_resolve_group_buy_preview_dispute_v2', {
          p_order: orderId, p_outcome: String(fields.get('outcome') ?? ''), p_resolution: String(fields.get('resolution') ?? ''),
        });
        setMessage(error ? '無法確認處理結果，請確認說明並重新查詢。' : '已登錄處理結論。');
      }
      const {data, error} = await client.rpc('admin_group_buy_preview_disputes_v2');
      if (error) throw error;
      setRows(data ?? []);
    } catch {
      setMessage('無法查詢爭議，請確認驗收操作權限。');
    } finally {
      setBusy(false);
    }
  }

  return <main className="institutionPage">
    <SiteHeader />
    <section className="portalSection"><div className="portalWrap">
      <h1>團購交付爭議驗收</h1>
      <a className="textRoute" href="/admin/group-buy/payment-preview">返回付款核對驗收</a>
      <button type="button" disabled={busy} onClick={() => void run()}>查詢爭議</button>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>目前沒有待查閱的測試爭議。</p>}
      {rows?.map(row => <article className="portalCard" key={row.order_id}>
        <h2>{row.title}</h2>
        <p>驗收單 {row.order_id.slice(0,8)} · {categories[row.category]} · {outcomes[row.outcome]}</p>
        <p>{row.details}</p>
        {row.resolution && <p>處理說明 {row.resolution}</p>}
        {row.outcome === 'pending' && <form onSubmit={event => {event.preventDefault(); void run(row.order_id, new FormData(event.currentTarget));}}>
          <label>案件結論 <select name="outcome"><option value="upheld">成立</option><option value="dismissed">不成立</option></select></label>
          <label>處理說明 <textarea name="resolution" maxLength={1000} required /></label>
          <button type="submit" disabled={busy}>登錄結論</button>
        </form>}
      </article>)}
    </div></section>
  </main>;
}
