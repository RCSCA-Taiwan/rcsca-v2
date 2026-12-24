'use client';

import {useState} from 'react';
import {csvCell} from '../../../../lib/spreadsheet-csv.mjs';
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

type Deduction = {deduction:number;net_after_deduction:number;evidence:string;recorded_at:string};

type Snapshot = {id:string;captured_at:string;product_net:number;shipping_balance:number};

export default function SnapshotBreakdown({proposalId, snapshot}: {proposalId:string; snapshot:Snapshot}) {
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null);
  const [deduction, setDeduction] = useState<Deduction | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function loadBreakdown() {
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const args = {p_proposal:proposalId,p_snapshot:snapshot.id};
      const [amounts,evidence] = await Promise.all([
        client.rpc('admin_group_buy_snapshot_breakdown_v2',args),
        client.rpc('admin_group_buy_snapshot_deduction_evidence_v2',args),
      ]);
      if (amounts.error || !amounts.data || evidence.error)
        throw amounts.error ?? evidence.error ?? new Error('Snapshot unavailable');
      setBreakdown(amounts.data);
      setDeduction(evidence.data);
    } catch {
      setMessage('無法讀取快照金額明細，請確認結算權限後重試。');
    } finally {
      setBusy(false);
    }
  }

  const shipping = breakdown?.shipping_reconciliation;
  function downloadBreakdown() {
    if (!breakdown) return;
    const rows = [
      ['項目','快照紀錄'],
      ['檔次編號',proposalId],
      ['快照編號',snapshot.id],
      ['快照保存時間（ISO 8601）',snapshot.captured_at],
      ['幣別','TWD'],
      ...fields.map(([key,label]) => [label,breakdown[key]]),
      ['商品淨額',snapshot.product_net],
      ['運費餘額',snapshot.shipping_balance],
      ['原運費核對時間（ISO 8601）',shipping?.recorded_at],
      ['原運費核對依據',shipping?.evidence],
      ...(deduction ? [
        ['驗收代扣款',deduction.deduction],
        ['驗收代扣後商品淨額',deduction.net_after_deduction],
        ['代扣依據登錄時間（ISO 8601）',deduction.recorded_at],
        ['驗收代扣款依據',deduction.evidence],
      ] : []),
    ];
    const csv = '\uFEFF' + rows.map(row => row.map(value =>
      typeof value === 'number' ? String(value) : csvCell(value)
    ).join(',')).join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `group-buy-settlement-snapshot-${snapshot.id}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url),1000);
  }

  return breakdown ? <>
    <dl aria-label="快照金額明細">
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
    </dl>
    {deduction && <dl aria-label="快照代扣款驗收明細">
      <dt>驗收代扣款</dt><dd>{currency.format(deduction.deduction)}</dd>
      <dt>驗收代扣後商品淨額</dt><dd>{currency.format(deduction.net_after_deduction)}</dd>
      <dt>代扣依據登錄時間（台灣時間）</dt>
      <dd><time dateTime={deduction.recorded_at}>{time.format(new Date(deduction.recorded_at))}</time></dd>
      <dt>驗收代扣款依據</dt><dd style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{deduction.evidence}</dd>
    </dl>}
    <button type="button" onClick={downloadBreakdown}>下載快照金額明細 CSV</button>
  </> : <>
    <button type="button" disabled={busy} onClick={() => void loadBreakdown()}>查看快照金額明細</button>
    {message && <p role="status">{message}</p>}
  </>;
}
