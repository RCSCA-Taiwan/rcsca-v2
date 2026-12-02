'use client';

import {useState} from 'react';
import SiteHeader from '../../SiteHeader';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Shipment = {order_id: string; title: string; quantity: number; method: string; recipient_name: string | null;
  recipient_phone: string | null; address: string | null; store_chain: string | null; store_code: string | null;
  store_name: string | null; carrier: string | null; test_tracking: string | null; received: boolean};

export default function GroupBuyDispatchPreview() {
  const [rows, setRows] = useState<Shipment[] | null>(null);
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
      const {data, error} = await client.rpc('my_group_buy_preview_dispatch_queue_v2');
      if (error) throw error;
      setRows(data ?? []);
    } catch {
      setMessage('無法讀取出貨驗收，請重新查詢。');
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
