'use client';

import {useRef,useState} from 'react';
import SnapshotBreakdown from './SnapshotBreakdown';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Receipt = {
  proposal_id:string;snapshot_id:string;title:string;confirmed_at:string;amount:number;reference:string|null;
  captured_at:string;product_net:number;shipping_balance:number;
};
const pageSize = 25;
const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});
const dateTime = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function PayoutPreviewRegister({disabled}: {disabled:boolean}) {
  const running = useRef(false);
  const [page,setPage] = useState<{rows:Receipt[];offset:number}|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(false);

  async function load(offset:number) {
    if (disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setError(false);
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_payout_preview_register_v3',{p_offset:offset});
      if (error) throw error;
      setPage({rows:data ?? [],offset});
    } catch {
      setPage(null);
      setError(true);
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  return <section aria-label="團購撥款驗收清單" aria-busy={busy}>
    <h2>團購撥款驗收清單</h2>
    <button type="button" disabled={disabled || busy} onClick={() => void load(0)}>查詢已確認撥款驗收</button>
    {error && <p role="status">無法讀取撥款驗收清單，請確認結算權限後重試。</p>}
    {page && (page.rows.length ? <ol>{page.rows.slice(0,pageSize).map(receipt => <li key={receipt.snapshot_id}>
      <h3>{receipt.title}</h3>
      <dl>
        <dt>快照編號</dt><dd style={{overflowWrap:'anywhere'}}>{receipt.snapshot_id}</dd>
        <dt>驗收時間（台灣時間）</dt>
        <dd><time dateTime={receipt.confirmed_at}>{dateTime.format(new Date(receipt.confirmed_at))}</time></dd>
        <dt>測試商品撥款金額</dt><dd>{currency.format(receipt.amount)}</dd>
        {receipt.reference
          ? <><dt>測試交易識別碼</dt><dd style={{overflowWrap:'anywhere'}}>{receipt.reference}</dd></>
          : <><dt>結案方式</dt><dd>商品零額，無銀行交易</dd></>}
      </dl>
      <details>
        <summary>查看已驗收快照</summary>
        <dl>
          <dt>原快照商品淨額</dt><dd>{currency.format(receipt.product_net)}</dd>
          <dt>原快照運費餘額</dt><dd>{currency.format(receipt.shipping_balance)}</dd>
          <dt>快照保存時間（台灣時間）</dt>
          <dd><time dateTime={receipt.captured_at}>{dateTime.format(new Date(receipt.captured_at))}</time></dd>
        </dl>
        <SnapshotBreakdown proposalId={receipt.proposal_id} snapshot={{
          id:receipt.snapshot_id,captured_at:receipt.captured_at,product_net:receipt.product_net,shipping_balance:receipt.shipping_balance,
        }} />
      </details>
    </li>)}</ol> : <p>此頁沒有已確認的撥款驗收紀錄。</p>)}
    {!!page?.offset && <button type="button" disabled={disabled || busy} onClick={() => void load(page.offset-pageSize)}>上一頁撥款驗收</button>}
    {page && page.rows.length>pageSize && <button type="button" disabled={disabled || busy}
      onClick={() => void load(page.offset+pageSize)}>下一頁撥款驗收</button>}
  </section>;
}
