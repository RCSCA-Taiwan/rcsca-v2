'use client';

import {useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type ReviewedRefund = {
  refund_id:string;order_id:string;title:string;product_amount:number;shipping_amount:number;
  reason:string;status:'paid'|'rejected';reviewed_at:string;review_note:string|null;reference:string|null;
};
const pageSize = 25;
const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function RefundPreviewHistory({ready}: {ready:boolean}) {
  const running = useRef(false);
  const [page,setPage] = useState<{rows:ReviewedRefund[];offset:number}|null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  async function load(offset:number) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_refund_preview_history_v2',{p_offset:offset});
      if (error) throw error;
      setPage({rows:data ?? [],offset});
    } catch {
      setPage(null);
      setMessage('無法查詢退款紀錄，請確認退款審查權限。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <section aria-label="團購已審退款紀錄" aria-busy={busy}>
    <h2>團購已審退款紀錄</h2>
    <button type="button" disabled={!ready || busy} onClick={() => void load(0)}>查詢已審退款</button>
    {message && <p role="status">{message}</p>}
    {page?.rows.length === 0 && <p>此頁沒有已審退款驗收紀錄。</p>}
    {page?.rows.slice(0,pageSize).map(refund => <article className="portalCard" key={refund.refund_id} style={{overflowWrap:'anywhere'}}>
      <h3>{refund.title}</h3>
      <dl>
        <dt>退款編號</dt><dd>{refund.refund_id}</dd>
        <dt>訂單編號</dt><dd>{refund.order_id}</dd>
        <dt>審查結果</dt><dd>{refund.status==='paid' ? '已登錄退款' : '已拒絕退款'}</dd>
        <dt>申請商品退款</dt><dd>{currency.format(refund.product_amount)}</dd>
        <dt>申請運費退款</dt><dd>{currency.format(refund.shipping_amount)}</dd>
        <dt>退款原因</dt><dd style={{whiteSpace:'pre-wrap'}}>{refund.reason}</dd>
        <dt>查核說明</dt><dd style={{whiteSpace:'pre-wrap'}}>{refund.review_note ?? '未記錄'}</dd>
        {refund.reference && <><dt>退款交易識別碼</dt><dd>{refund.reference}</dd></>}
        <dt>審查時間（台灣時間）</dt>
        <dd><time dateTime={refund.reviewed_at}>{time.format(new Date(refund.reviewed_at))}</time></dd>
      </dl>
    </article>)}
    {!!page?.offset && <button type="button" disabled={busy} onClick={() => void load(page.offset-pageSize)}>上一頁退款紀錄</button>}
    {page && page.rows.length>pageSize && <button type="button" disabled={busy} onClick={() => void load(page.offset+pageSize)}>下一頁退款紀錄</button>}
  </section>;
}
