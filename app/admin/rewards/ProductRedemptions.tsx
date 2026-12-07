'use client';

import {useEffect, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

import ProductDeliveryEvents from './ProductDeliveryEvents';
import ProductDeliveryDetails from './ProductDeliveryDetails';

type Redemption = {
  reservation_id: string;
  grouped?: boolean;
  title: string;
  quantity: number;
  points: number;
  status: string;
  tracking_reference: string | null;
};

const statusLabels: Record<string, string> = {reserved: '待出貨', dispatched: '已出貨', delivered: '已確認送達', cancelled: '已取消', delivery_exception: '配送異常', return_received: '已收回退件，待驗收', return_restocked: '退件結案，已回補庫存及共享點', return_refunded: '退件結案，已退回共享點，未回補庫存', return_inspected: '退件結案，已按驗收結果回補', return_partial: '部分退件已結案'};

export default function ProductRedemptions() {
  const [rows, setRows] = useState<Redemption[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [loaded, setLoaded] = useState(false);

  async function refresh() {
    const client = getFulfillmentClient();
    const [individual, grouped] = await Promise.all([
      client.rpc('admin_product_redemptions_v2'),
      client.rpc('admin_enterprise_product_orders_v2'),
    ]);
    if (individual.error || grouped.error) {
      setMessage('無法讀取商品兌換紀錄，請確認管理員權限後重新整理。');
      return;
    }
    setRows([...(grouped.data ?? []).map(row => ({...row, grouped: true})), ...(individual.data ?? [])]);
    setLoaded(true);
  }

  useEffect(() => { void refresh(); }, []);

  async function update(row: Redemption, action: 'dispatch' | 'cancel', tracking: string | null) {
    if (busy) return;
    if (action === 'cancel' && !window.confirm('確定取消這筆兌換並退回共享點？')) return;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const args = {p_action: action, p_tracking: tracking};
      const {error} = row.grouped
        ? await client.rpc('admin_update_enterprise_product_order_v2', {...args, p_order: row.reservation_id})
        : await client.rpc('admin_update_product_redemption_v2', {...args, p_reservation: row.reservation_id});
      if (error) {
        setMessage(error.message === 'product_batch_expired'
          ? '配貨批次已過效期，請核對庫存。'
          : '操作未完成，請核對最新狀態後再試。');
      } else {
        setMessage(action === 'dispatch' ? '出貨已登錄。' : '兌換已取消，共享點已退回。');
      }
      await refresh();
    } catch {
      setMessage('連線中斷，請重新整理並核對兌換狀態。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="portalCard" aria-labelledby="enterprise-product-redemptions" style={{overflowWrap: 'anywhere'}}>
      <h2 id="enterprise-product-redemptions">企業商品兌換</h2>
      <p role="status">{message}</p>
      {loaded && rows.length === 0 && <p>目前沒有商品兌換紀錄。</p>}
      {rows.map(row => (
        <article key={`${row.grouped ? 'order' : 'line'}-${row.reservation_id}`}>
          <h3>{row.grouped ? '合併兌換 · ' : ''}{row.title}</h3>
          <p>{row.quantity} 件 · {row.points} 點 · {statusLabels[row.status] ?? row.status}</p>
          <p>兌換編號 {row.reservation_id}</p>
          {row.tracking_reference && <p>物流單號 {row.tracking_reference}</p>}
          {row.grouped && row.status !== 'cancelled' && <ProductDeliveryDetails key={row.status} orderId={row.reservation_id} pending={row.status === 'reserved'} />}
          {row.grouped && ['dispatched', 'delivered', 'delivery_exception', 'return_received', 'return_restocked', 'return_refunded', 'return_inspected', 'return_partial'].includes(row.status) && (
            <ProductDeliveryEvents key={row.status} orderId={row.reservation_id} status={row.status} refresh={refresh} />
          )}
          {row.status === 'reserved' && (
            <form onSubmit={event => {
              event.preventDefault();
              const tracking = String(new FormData(event.currentTarget).get('tracking') ?? '').trim();
              if (tracking) void update(row, 'dispatch', tracking);
            }}>
              <label>物流單號 <input name="tracking" required maxLength={180} /></label>
              <button type="submit" disabled={busy}>登錄出貨</button>
              <button type="button" disabled={busy} onClick={() => void update(row, 'cancel', null)}>取消兌換</button>
            </form>
          )}
        </article>
      ))}
    </section>
  );
}
