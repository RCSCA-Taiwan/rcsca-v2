'use client';

import {useEffect, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Shipment = {order_id: string; carrier: string; test_tracking: string; received_at: string | null};

export default function GroupBuyShipmentPreview() {
  const [rows, setRows] = useState<Shipment[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(orderId?: string) {
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      if (orderId) {
        const {error} = await client.rpc('member_receive_group_buy_preview_v2', {p_order: orderId});
        if (error) throw error;
        setMessage('已確認測試收件。');
      }
      const {data, error} = await client.rpc('my_group_buy_preview_shipments_v2');
      if (error) throw error;
      setRows(data ?? []);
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
    <ul>{rows?.map(row => <li key={row.order_id}>
      {row.order_id.slice(0,8)} · {row.carrier} · {row.test_tracking} · {row.received_at ? '已確認收件' : '已登錄出貨'}
      {!row.received_at && <button type="button" disabled={busy} onClick={() => void run(row.order_id)}>確認測試收件</button>}
    </li>)}</ul>
  </section>;
}
