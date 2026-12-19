'use client';

import {useEffect, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Shipment = {order_id: string; carrier: string; test_tracking: string; received_at: string | null};

type Refund = {order_id: string; product_amount: number; shipping_amount: number};
type Dispute = {order_id: string; category: string; details: string; outcome: string; resolution: string | null};
const outcomes: Record<string, string> = {pending: '待處理', upheld: '成立', dismissed: '不成立'};

export default function GroupBuyShipmentPreview() {
  const [rows, setRows] = useState<Shipment[] | null>(null);
  const [disputes, setDisputes] = useState<Dispute[] | null>(null);
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(orderId?: string, fields?: FormData) {
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      if (orderId && fields) {
        const {error} = await client.rpc('member_open_group_buy_preview_dispute_v2', {
          p_order: orderId, p_category: String(fields.get('category') ?? ''), p_details: String(fields.get('details') ?? ''),
        });
        if (error) throw error;
        setMessage('已送出交付爭議驗收。');
      } else if (orderId) {
        const {error} = await client.rpc('member_receive_group_buy_preview_v2', {p_order: orderId});
        if (error) throw error;
        setMessage('已確認測試收件。');
      }
      const [shipments, reviews, payments] = await Promise.all([
        client.rpc('my_group_buy_preview_shipments_v2'), client.rpc('my_group_buy_preview_disputes_v2'),
        client.rpc('my_group_buy_preview_refunds_v2'),
      ]);
      if (shipments.error || reviews.error) throw shipments.error ?? reviews.error;
      setRows(shipments.data ?? []);
      setDisputes(reviews.data ?? []);
      setRefunds(payments.data ?? []);
    } catch {
      setMessage('無法確認物流狀態，請重新查詢。');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void run(); }, []);

  return <section className="portalCard">
    <h2>我的測試物流</h2>
    <button type="button" disabled={busy} onClick={() => void run()}>更新物流</button>
    {message && <p role="status">{message}</p>}
    {rows?.length === 0 && <p>目前沒有測試出貨。</p>}
    <ul>{rows?.map(row => {
      const refund = refunds.find(item => item.order_id === row.order_id);
      const dispute = disputes?.find(item => item.order_id === row.order_id);
      return <li key={row.order_id}>
      {row.order_id.slice(0,8)} · {row.carrier} · {row.test_tracking} · {row.received_at ? '已確認收件' : '已登錄出貨'}
      {!row.received_at && <button type="button" disabled={busy} onClick={() => void run(row.order_id)}>確認測試收件</button>}
      {dispute ? <p>交付爭議 · {outcomes[dispute.outcome]}{dispute.resolution && ` · ${dispute.resolution}`}</p> : disputes && (
        <details>
          <summary>回報交付問題</summary>
          <form onSubmit={event => {event.preventDefault(); void run(row.order_id, new FormData(event.currentTarget));}}>
            <label>問題類別 <select name="category">
              <option value="not_received">未收到</option><option value="damaged">商品損壞</option>
              <option value="wrong_item">收到的商品有誤</option><option value="other">其他</option>
            </select></label>
            <label>測試問題說明 <textarea name="details" maxLength={1000} required /></label>
            <button type="submit" disabled={busy}>送出測試爭議</button>
          </form>
        </details>
      )}
      {refund && <p>測試退款 · 商品 NT$ {refund.product_amount} · 運費 NT$ {refund.shipping_amount}</p>}
    </li>;
    })}</ul>
  </section>;
}
