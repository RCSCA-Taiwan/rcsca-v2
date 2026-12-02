'use client';

import {useEffect, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Redemption = {
  reservation_id: string;
  title: string;
  quantity: number;
  points: number;
  status: string;
  tracking_reference: string | null;
};

const statusLabels: Record<string, string> = {reserved: '待出貨', dispatched: '已出貨', cancelled: '已取消'};

export default function ProductRedemptions() {
  const [rows, setRows] = useState<Redemption[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [loaded, setLoaded] = useState(false);

  async function refresh() {
    const {data, error} = await getFulfillmentClient().rpc('admin_product_redemptions_v2');
    if (error) {
      setMessage('無法讀取商品兌換紀錄，請確認管理員權限後重新整理。');
      return;
    }
    setRows(data ?? []);
    setLoaded(true);
  }

  useEffect(() => { void refresh(); }, []);

  async function update(id: string, action: 'dispatch' | 'cancel', tracking: string | null) {
    if (busy) return;
    if (action === 'cancel' && !window.confirm('確定取消這筆兌換並退回共享點？')) return;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_update_product_redemption_v2', {
        p_reservation: id, p_action: action, p_tracking: tracking,
      });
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
    <section className="portalCard">
      <h2>企業商品兌換</h2>
      <p role="status">{message}</p>
      {loaded && rows.length === 0 && <p>目前沒有商品兌換紀錄。</p>}
      {rows.map(row => (
        <article key={row.reservation_id}>
          <h3>{row.title}</h3>
          <p>{row.quantity} 件 · {row.points} 點 · {statusLabels[row.status] ?? row.status}</p>
          <p>兌換編號 {row.reservation_id}</p>
          {row.tracking_reference && <p>物流單號 {row.tracking_reference}</p>}
          {row.status === 'reserved' && (
            <form onSubmit={event => {
              event.preventDefault();
              const tracking = String(new FormData(event.currentTarget).get('tracking') ?? '').trim();
              if (tracking) void update(row.reservation_id, 'dispatch', tracking);
            }}>
              <label>物流單號 <input name="tracking" required maxLength={180} /></label>
              <button type="submit" disabled={busy}>登錄出貨</button>
              <button type="button" disabled={busy} onClick={() => void update(row.reservation_id, 'cancel', null)}>取消兌換</button>
            </form>
          )}
        </article>
      ))}
    </section>
  );
}
