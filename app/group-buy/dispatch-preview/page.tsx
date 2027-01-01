'use client';

import {useState} from 'react';
import {groupBuyShippingCSV} from '../../../lib/group-buy-shipping-export.mjs';
import SiteHeader from '../../SiteHeader';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Shipment = {order_id: string; title: string; quantity: number; method: string; recipient_name: string | null;
  recipient_phone: string | null; address: string | null; store_chain: string | null; store_code: string | null;
  store_name: string | null; carrier: string | null; test_tracking: string | null; received: boolean};

export default function GroupBuyDispatchPreview() {
  const [rows, setRows] = useState<Shipment[] | null>(null);
  const [campaigns, setCampaigns] = useState<{id: string; title: string}[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(orderId?: string, fields?: FormData) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      if (orderId && fields) {
        const {error} = await client.rpc('seller_dispatch_group_buy_preview_v2', {
          p_order: orderId, p_carrier: String(fields.get('carrier') ?? ''), p_tracking: String(fields.get('tracking') ?? ''),
        });
        if (error) {
          setMessage(error.message === 'invalid_group_buy_preview_tracking' ? '請使用 TEST- 開頭的測試單號。' : '無法確認出貨，請查看最新驗收狀態。');
        } else {
          setMessage('已登錄測試出貨。');
        }
      }
      const [queue, applications] = await Promise.all([
        client.rpc('my_group_buy_preview_dispatch_queue_v2'), client.rpc('my_group_buy_application_reviews_v2'),
      ]);
      if (queue.error || applications.error) throw queue.error ?? applications.error;
      setRows(queue.data ?? []);
      setCampaigns((applications.data ?? []).filter(proposal => proposal.status === 'scheduled'));
    } catch {
      setMessage('無法讀取出貨驗收，請重新查詢。');
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    if (busy || !selected) return;
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('my_group_buy_preview_dispatch_export_v2', {p_proposal: selected});
      if (error) throw error;
      if (!data?.length) {
        setMessage('這檔目前沒有可匯出的待出貨驗收單。');
        return;
      }
      const csv = groupBuyShippingCSV(data);
      const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = `group-buy-preview-shipping-${selected}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(`已下載 ${data.length} 筆待出貨驗收單。`);
    } catch {
      setMessage('無法下載驗收出貨表，請重新查詢。');
    } finally {
      setBusy(false);
    }
  }

  return <main>
    <SiteHeader />
    <section className="portalSection"><div className="portalWrap">
      <h1>發起者出貨驗收</h1>
      <a className="textRoute" href="/group-buy/submit-v2">返回團購申請</a>
      <p>僅登錄測試物流，請勿實際出貨。</p>
      <button type="button" disabled={busy} onClick={() => void run()}>查詢驗收單</button>
      {campaigns.length > 0 && (
        <div>
          <label>出貨表檔次 <select value={selected} disabled={busy} onChange={event => setSelected(event.currentTarget.value)}>
            <option value="">選擇已排程檔次</option>
            {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.title}</option>)}
          </select></label>
          <button type="button" disabled={busy || !selected} onClick={() => void download()}>下載待出貨驗收表 CSV</button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>目前沒有可處理的驗收單。</p>}
      {rows?.map(row => <article className="portalCard" key={row.order_id}>
        <h2>{row.title}</h2>
        <p>{row.order_id.slice(0,8)} · {row.quantity} 份</p>
        {row.test_tracking ? <p>{row.carrier} · {row.test_tracking} · {row.received ? '已確認測試收件' : '已登錄測試出貨'}</p> : <>
          <p>{row.recipient_name} · {row.recipient_phone}</p>
          <p>{row.method === 'home' ? row.address : [row.store_chain, row.store_code, row.store_name].filter(Boolean).join(' · ')}</p>
          <form onSubmit={event => {event.preventDefault(); void run(row.order_id, new FormData(event.currentTarget));}}>
            <label>測試物流商 <input name="carrier" maxLength={80} required /></label>
            <label>測試物流單號 <input name="tracking" maxLength={53} required /></label>
            <button type="submit" disabled={busy}>登錄測試出貨</button>
          </form>
        </>}
      </article>)}
    </div></section>
  </main>;
}
