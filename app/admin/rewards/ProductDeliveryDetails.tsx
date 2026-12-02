'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Delivery = {recipient: string; phone: string; address: string; fee_ntd: number};

export default function ProductDeliveryDetails({orderId}: {orderId: string}) {
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');

  async function toggle() {
    if (delivery) {
      setDelivery(null);
      return;
    }
    setLoading(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_enterprise_product_delivery_v2', {p_order: orderId});
      if (error) throw error;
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
        {loading ? '讀取中' : delivery ? '隱藏收件資料' : '查看收件資料'}
      </button>
      {message && <p role="status">{message}</p>}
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
