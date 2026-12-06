'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

type Order = {
  order_id: string;
  title: string;
  quantity: number;
  points: number;
  fee_ntd: number;
  status: string;
  tracking_reference: string | null;
  created_at: string;
};

const statusLabels: Record<string, string> = {
  reserved: '待出貨',
  dispatched: '已出貨',
  cancelled: '已取消',
  delivery_exception: '配送異常，協會處理中',
  return_received: '協會已收回退件，待驗收',
  return_restocked: '退件已結案，共享點已按原效期退回',
  return_inspected: '退件已結案，共享點已按原效期退回',
  return_refunded: '退件已結案，共享點已按原效期退回',
};
const date = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeZone: 'Asia/Taipei'});

export default function ProductOrderHistory() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');

  async function loadOrders() {
    setLoading(true);
    setOrders(null);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_enterprise_product_orders_v2');
      if (error) {
        setMessage(error.message === 'login_required' || error.code === '42501'
          ? '請登入查詢兌換紀錄。'
          : '無法讀取兌換紀錄，請稍後再試。');
      } else {
        setOrders(data ?? []);
      }
    } catch {
      setMessage('連線中斷，請重新查詢。');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="portalSection">
      <div className="portalWrap">
        <h2>我的商品兌換</h2>
        <button type="button" disabled={loading} onClick={() => void loadOrders()}>
          {loading ? '讀取中' : '查詢兌換紀錄'}
        </button>
        {message && <p role="status">{message}</p>}
        {orders?.length === 0 && <p>目前沒有商品兌換紀錄。</p>}
        {orders && orders.length > 0 && (
          <ul>
            {orders.map(order => (
              <li key={order.order_id}>
                <h3>{order.title}</h3>
                <p>{date.format(new Date(order.created_at))} · {statusLabels[order.status] ?? order.status}</p>
                <p>{order.quantity} 件 · {order.points} 點 · 運費 NT$ {order.fee_ntd}</p>
                <p>訂單編號 {order.order_id}</p>
                {order.tracking_reference && <p>物流單號 {order.tracking_reference}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
