'use client';

import {useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Order = {order_id:string; received:number; refunded:number; balance:number};
const pageSize = 25;
const currency = new Intl.NumberFormat('zh-TW', {style:'currency',currency:'TWD',maximumFractionDigits:2});

export default function ShippingOrderBreakdown({proposalId, disabled}: {proposalId:string; disabled:boolean}) {
  const running = useRef(false);
  const [page,setPage] = useState<{orders:Order[];offset:number;hasMore:boolean} | null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  async function load(offset:number) {
    if (disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_shipping_orders_v2',{p_proposal:proposalId,p_offset:offset});
      if (error) throw error;
      setPage({orders:(data ?? []).slice(0,pageSize),offset,hasMore:(data?.length ?? 0)>pageSize});
    } catch {
      setPage(null);
      setMessage('無法讀取運費明細，請確認結算權限後重試。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <section aria-label="逐筆運費明細" aria-busy={busy}>
    <h3>逐筆運費明細</h3>
    <button type="button" disabled={disabled || busy} onClick={() => void load(0)}>查詢逐筆運費</button>
    {message && <p role="alert">{message}</p>}
    {page && (page.orders.length > 0 ? <ul>{page.orders.map(order => <li key={order.order_id}>
      <p style={{overflowWrap:'anywhere'}}>訂單 {order.order_id}</p>
      <p>實收 {currency.format(order.received)} · 已核實退款 {currency.format(order.refunded)} · 餘額 {currency.format(order.balance)}</p>
    </li>)}</ul> : <p>此頁沒有已核實付款的正式訂單。</p>)}
    {page && page.offset > 0 && <button type="button" disabled={disabled || busy} onClick={() => void load(page.offset-pageSize)}>上一頁運費</button>}
    {page?.hasMore && <button type="button" disabled={disabled || busy} onClick={() => void load(page.offset+pageSize)}>下一頁運費</button>}
  </section>;
}
