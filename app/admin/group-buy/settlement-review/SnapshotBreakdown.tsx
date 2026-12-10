'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

const currency = new Intl.NumberFormat('zh-TW', {style:'currency', currency:'TWD', maximumFractionDigits:2});
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});
const fields = [
  ['verified_order_count', '核實訂單筆數', false],
  ['eligible_order_count', '有效成交筆數', false],
  ['gross_product_receipts', '商品實收', true],
  ['refunded_product_amount', '商品已退款', true],
  ['base_fee', '基本費', true],
  ['per_order_fee', '每筆訂單費', true],
  ['service_fee', '服務費合計', true],
  ['gross_shipping_receipts', '運費實收', true],
  ['refunded_shipping_amount', '運費已退款', true],
] as const;
type Breakdown = Record<(typeof fields)[number][0], number | null> & {
  shipping_reconciliation?: {recorded_at:string;evidence:string} | null;
};

export default function SnapshotBreakdown({proposalId, snapshotId}: {proposalId:string; snapshotId:string}) {
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function loadBreakdown() {
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_group_buy_snapshot_breakdown_v2', {
        p_proposal: proposalId, p_snapshot: snapshotId,
      });
      if (error || !data) throw error ?? new Error('Snapshot unavailable');
      setBreakdown(data);
    } catch {
      setMessage('無法讀取快照金額明細，請確認結算權限後重試。');
    } finally {
      setBusy(false);
    }
  }

  const shipping = breakdown?.shipping_reconciliation;
  return breakdown ? <dl aria-label="快照金額明細">
    {fields.map(([key, label, isCurrency]) => {
      const value = breakdown[key];
      return <div key={key}>
        <dt>{label}</dt><dd>{value == null ? '未記錄' : isCurrency ? currency.format(value) : value}</dd>
      </div>;
    })}
    {shipping && <>
      <div><dt>原運費核對時間（台灣時間）</dt>
        <dd><time dateTime={shipping.recorded_at}>{time.format(new Date(shipping.recorded_at))}</time></dd>
      </div>
      <div><dt>原運費核對依據</dt>
        <dd style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{shipping.evidence}</dd>
      </div>
    </>}
  </dl> : <>
    <button type="button" disabled={busy} onClick={() => void loadBreakdown()}>查看快照金額明細</button>
    {message && <p role="status">{message}</p>}
  </>;
}
