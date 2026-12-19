'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Estimate = {
  status: string; matched_orders: number; eligible_orders: number; held_orders: number;
  product_total: number; shipping_total: number; product_refund: number; shipping_refund: number;
  base_fee: number; per_order_fee: number; service_fee: number; estimated_product_net: number | null;
};
const status: Record<string, string> = {
  empty: '目前無核對相符的驗收單',
  held: '有待處理的交付或爭議',
  negative: '試算為負，須人工核對',
  estimated: '已完成試算',
};

export default function GroupBuySettlementPreview({proposalId}: {proposalId: string}) {
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function load() {
    setBusy(true);
    setMessage('');
    setEstimate(null);
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_group_buy_preview_settlement_v2', {p_proposal: proposalId});
      if (error || !data) throw error ?? Error('estimate_unavailable');
      setEstimate(data as unknown as Estimate);
    } catch {
      setMessage('無法讀取結算試算，請確認檔次與驗收權限。');
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <button type="button" disabled={busy} onClick={() => void load()}>試算測試結算</button>
    {message && <p role="status">{message}</p>}
    {estimate && <>
      <p role="status">{status[estimate.status]}</p>
      <dl>
        <dt>核對相符／有效／待處理</dt><dd>{estimate.matched_orders}／{estimate.eligible_orders}／{estimate.held_orders} 筆</dd>
        <dt>商品款／商品退款</dt><dd>NT$ {estimate.product_total}／NT$ {estimate.product_refund}</dd>
        <dt>運費／運費退款</dt><dd>NT$ {estimate.shipping_total}／NT$ {estimate.shipping_refund}</dd>
        <dt>服務費</dt><dd>NT$ {estimate.service_fee}</dd>
        <dt>商品淨額試算</dt><dd>{estimate.estimated_product_net === null ? '待處理' : `NT$ ${estimate.estimated_product_net}`}</dd>
      </dl>
    </>}
  </section>;
}
