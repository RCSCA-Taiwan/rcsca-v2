'use client';

import {useRef, useState} from 'react';
import type {FormEvent} from 'react';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

type Item = {reward_id: string; point_cost: number; quantity: number};
type Request = {
  p_request: string;
  p_items: Item[];
  p_recipient: string;
  p_phone: string;
  p_address: string;
  p_quoted_fee_ntd: number;
};

const errors: Record<string, string> = {
  active_member_required: '請確認本年度會籍有效。',
  product_checkout_closed: '目前未開放結帳。',
  product_order_stock_unavailable: '部分商品庫存不足，請重新讀取商品。',
  product_order_price_changed: '商品點數已變更，請重新讀取商品。',
  insufficient_points: '共享點不足。',
  invalid_product_delivery: '請檢查收件資料與電話格式。',
  invalid_product_order: '請選擇 1 至 50 種商品。',
};

export default function ProductCheckout({items, catalogReady, onViewOrder, onSelectionLock}: {
  items: Item[];
  catalogReady: boolean;
  onViewOrder: (order: string) => void;
  onSelectionLock: (locked: boolean) => void;
}) {
  const submitting = useRef(false);
  const [request, setRequest] = useState<Request | null>(null);
  const [busy, setBusy] = useState(false);
  const [order, setOrder] = useState('');
  const [message, setMessage] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || order || (!request && (!catalogReady || items.length === 0 || items.length > 50))) return;
    const fields = new FormData(event.currentTarget);
    const payload = request ?? {
      p_request: crypto.randomUUID(),
      p_items: items,
      p_recipient: String(fields.get('recipient') ?? ''),
      p_phone: String(fields.get('phone') ?? ''),
      p_address: String(fields.get('address') ?? ''),
      p_quoted_fee_ntd: 0,
    };
    submitting.current = true;
    onSelectionLock(true);
    setRequest(payload);
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_checkout_enterprise_products_v2', payload);
      if (error) {
        const reason = errors[error.message];
        if (reason && !request) {
          setRequest(null);
          onSelectionLock(false);
        }
        setMessage(reason ?? '送出狀態未確認，請重試原兌換。');
      } else if (data) {
        setOrder(data);
        setRequest(null);
      } else {
        setMessage('送出狀態未確認，請重試原兌換。');
      }
    } catch {
      setMessage('連線中斷，請重試原兌換。');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (order) return (
    <div>
      <p role="status">兌換已送出。訂單編號 {order}</p>
      <button type="button" onClick={() => onViewOrder(order)}>查看這筆商品兌換</button>
    </div>
  );
  return (
    <form onSubmit={event => void submit(event)}>
      <h2>結帳驗收</h2>
      <fieldset disabled={Boolean(request)}>
        <label>收件人 <input name="recipient" required maxLength={80} /></label>
        <label>電話 <input name="phone" type="tel" required maxLength={24} /></label>
        <label>地址 <input name="address" required maxLength={300} /></label>
      </fieldset>
      <button type="submit" disabled={busy || (!request && (!catalogReady || items.length === 0 || items.length > 50))}>
        {busy ? '送出中' : request ? '重試原兌換' : '確認兌換'}
      </button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}
