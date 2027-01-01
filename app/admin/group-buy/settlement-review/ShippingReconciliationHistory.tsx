'use client';

import {useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Receipt = {id:string;recorded_at:string;received:number;refunded:number;evidence:string};
const pageSize = 25;
const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function ShippingReconciliationHistory({proposalId,disabled}: {proposalId:string;disabled:boolean}) {
  const running = useRef(false);
  const [page,setPage] = useState<{receipts:Receipt[];offset:number;hasMore:boolean}|null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  async function load(offset:number) {
    if (disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_shipping_reconciliation_history_v2',
        {p_proposal:proposalId,p_offset:offset});
      if (error) throw error;
      setPage({receipts:(data ?? []).slice(0,pageSize),offset,hasMore:(data?.length ?? 0)>pageSize});
    } catch {
      setPage(null);
      setMessage('無法讀取運費核對歷史，請確認結算權限後重試。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <section aria-label="運費核對歷史" aria-busy={busy}>
    <button type="button" disabled={disabled || busy} onClick={() => void load(0)}>查詢運費核對歷史</button>
    {message && <p role="alert">{message}</p>}
    {page && (page.receipts.length ? <ol>{page.receipts.map(receipt => <li key={receipt.id}>
      <p><time dateTime={receipt.recorded_at}>{time.format(new Date(receipt.recorded_at))}</time></p>
      <p>運費實收 {currency.format(receipt.received)} · 已核實退款 {currency.format(receipt.refunded)}</p>
      <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{receipt.evidence}</p>
    </li>)}</ol> : <p>此頁沒有運費核對紀錄。</p>)}
    {!!page?.offset && <button type="button" disabled={disabled || busy} onClick={() => void load(page.offset-pageSize)}>上一頁核對紀錄</button>}
    {page?.hasMore && <button type="button" disabled={disabled || busy} onClick={() => void load(page.offset+pageSize)}>下一頁核對紀錄</button>}
  </section>;
}
