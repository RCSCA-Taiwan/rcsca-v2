'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Delivery = {recipient: string; phone: string; address: string; fee_ntd: number};

type PackingBatch = {reservation_id: string; batch_id: string; title: string; source: string; batch: string | null; quantity: number; expires_on: string | null};

export default function ProductDeliveryDetails({orderId, pending}: {orderId: string; pending: boolean}) {
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [batches, setBatches] = useState<PackingBatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');

  async function toggle() {
    if (delivery) {
      setDelivery(null);
      setBatches([]);
      return;
    }
    setLoading(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const [{data, error}, packing] = await Promise.all([
        client.rpc('admin_enterprise_product_delivery_v2', {p_order: orderId}),
        pending ? client.rpc('admin_enterprise_product_packing_list_v2', {p_order: orderId}) : null,
      ]);
      if (error || packing?.error) throw error ?? packing?.error;
      setBatches(packing?.data ?? []);
      setDelivery(data?.[0] ?? null);
      if (!data?.length) setMessage('此訂單目前沒有可查看的收件資料。');
    } catch {
      setMessage('無法讀取收件資料，請確認管理員權限後重試。');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <button type="button" disabled={loading} aria-expanded={Boolean(delivery)} onClick={() => void toggle()}>
        {loading ? '讀取中' : delivery ? '隱藏配送資料' : '查看配送資料'}
      </button>
      {message && <p role="status">{message}</p>}
      {delivery && pending && (
        <>
          <h4>揀貨明細</h4>
          {batches.length === 0 && <p>目前沒有待揀貨批次，請重新整理訂單狀態。</p>}
          <ul>
            {batches.map(batch => (
              <li key={`${batch.reservation_id}-${batch.source}-${batch.batch_id}`}>
                <strong>{batch.title} · {batch.quantity} 件</strong>
                <p>{batch.source === 'member_gift' ? '會員共享品' : '企業共享品'} · 批次 {batch.batch ?? '未填'}</p>
                {batch.expires_on && <p>效期 {batch.expires_on}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      {delivery && (
        <dl>
          <dt>收件人</dt><dd>{delivery.recipient}</dd>
          <dt>電話</dt><dd>{delivery.phone}</dd>
          <dt>地址</dt><dd>{delivery.address}</dd>
          <dt>結帳運費</dt><dd>NT$ {delivery.fee_ntd}</dd>
        </dl>
      )}
    </div>
  );
}
