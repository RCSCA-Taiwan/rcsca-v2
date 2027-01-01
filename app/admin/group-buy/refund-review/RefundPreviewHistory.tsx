'use client';

import {useCallback, useEffect, useRef, useState, type FormEvent} from 'react';
import {csvCell} from '../../../../lib/spreadsheet-csv.mjs';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type ReviewedRefund = {
  refund_id:string;order_id:string;title:string;product_amount:number;shipping_amount:number;
  reason:string;status:'paid'|'rejected';reviewed_at:string;review_note:string|null;reference:string|null;
};
type Filters = {status:string;lookup:string;from:string;through:string};
const defaultFilters: Filters = {status:'all',lookup:'',from:'',through:''};
const pageSize = 25;
const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

function recordedRefundCents(refund:ReviewedRefund) {
  if (refund.status !== 'paid') return {product:0,shipping:0,total:0};
  const product = Math.round(refund.product_amount * 100);
  const shipping = Math.round(refund.shipping_amount * 100);
  return {product,shipping,total:product + shipping};
}

export default function RefundPreviewHistory({ready}: {ready:boolean}) {
  const lookupInput = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  const [page,setPage] = useState<{rows:ReviewedRefund[];offset:number;filters:Filters}|null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  const load = useCallback(async (offset:number,filters:Filters) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_refund_preview_history_v4',{
        p_offset:offset,p_status:filters.status,p_lookup:filters.lookup,p_from:filters.from || null,p_through:filters.through || null,
      });
      if (error) throw error;
      setPage({rows:data ?? [],offset,filters});
    } catch (error) {
      setPage(null);
      const code = (error as {message?:string})?.message;
      setMessage(code === 'group_buy_refund_history_invalid_lookup' ? '請輸入完整的退款編號或訂單編號。'
        : code === 'group_buy_refund_history_invalid_dates' ? '請確認審查起日早於或等於迄日。'
        : '無法查詢退款紀錄，請確認退款審查權限。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  },[]);

  useEffect(() => {
    if (!ready) return;
    const order = new URLSearchParams(window.location.search).get('refundOrder');
    if (!order || !lookupInput.current) return;
    lookupInput.current.value = order;
    void load(0,{...defaultFilters,lookup:order});
  },[ready,load]);

  function search(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void load(0,{status:String(fields.get('status')),lookup:String(fields.get('lookup')).trim(),
      from:String(fields.get('from')),through:String(fields.get('through'))});
  }

  const visibleRefunds = page?.rows.slice(0,pageSize) ?? [];
  const recorded = visibleRefunds.reduce((totals,refund) => {
    const {product,shipping} = recordedRefundCents(refund);
    return {product:totals.product + product,shipping:totals.shipping + shipping};
  },{product:0,shipping:0});

  function resetSearch() {
    const url = new URL(window.location.href);
    if (url.searchParams.has('refundOrder')) {
      url.searchParams.delete('refundOrder');
      window.history.replaceState(window.history.state,'',url);
    }
    void load(0,defaultFilters);
  }

  function downloadPage() {
    if (!ready || !page || !visibleRefunds.length || running.current) return;
    const rows = [
      ['檔次名稱','退款編號','訂單編號','審查結果','幣別','申請商品退款','申請運費退款',
        '審查時間（ISO 8601）','退款原因','查核說明','退款交易識別碼','已登錄退款金額','已登錄商品退款','已登錄運費退款'],
      ...visibleRefunds.map(refund => {
        const {total,product,shipping} = recordedRefundCents(refund);
        return [
          refund.title,refund.refund_id,refund.order_id,refund.status==='paid' ? '已登錄退款' : '已拒絕退款',
          'TWD',refund.product_amount,refund.shipping_amount,refund.reviewed_at,refund.reason,refund.review_note,
          refund.reference,total / 100,product / 100,shipping / 100,
        ];
      }),
    ];
    const csv = '\uFEFF' + rows.map(row => row.map(value =>
      typeof value === 'number' ? String(value) : csvCell(value)
    ).join(',')).join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `group-buy-refund-preview-history-page-${page.offset/pageSize+1}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url),1000);
  }

  return <section id="reviewed-refund-history" aria-label="團購已審退款紀錄" aria-busy={busy}>
    <h2>團購已審退款紀錄</h2>
    <form className="partnerComposerGrid" onSubmit={search} onReset={resetSearch}>
      <div>
        <label htmlFor="refund-history-status">退款結果</label>
        <select id="refund-history-status" name="status" defaultValue="all" disabled={!ready || busy}>
          <option value="all">全部</option>
          <option value="paid">已登錄退款</option>
          <option value="rejected">已拒絕退款</option>
        </select>
      </div>
      <label>退款編號或訂單編號<input ref={lookupInput} name="lookup" disabled={!ready || busy} /></label>
      <label>審查起日（台北時間）<input name="from" type="date" disabled={!ready || busy} /></label>
      <label>審查迄日（台北時間）<input name="through" type="date" disabled={!ready || busy} /></label>
      <button disabled={!ready || busy}>查詢已審退款</button>
      <button type="reset" disabled={!ready || busy}>清除退款篩選</button>
    </form>
    {!!visibleRefunds.length && <>
      <p>當頁已登錄退款合計：{currency.format((recorded.product + recorded.shipping) / 100)}</p>
      <dl>
        <dt>當頁已登錄商品退款</dt><dd>{currency.format(recorded.product / 100)}</dd>
        <dt>當頁已登錄運費退款</dt><dd>{currency.format(recorded.shipping / 100)}</dd>
      </dl>
      <button type="button" disabled={!ready || busy} onClick={downloadPage}>下載此頁已審退款 CSV</button>
    </>}
    {page && !busy && <p>
      查詢結果：{page.filters.status === 'paid' ? '已登錄退款' : page.filters.status === 'rejected' ? '已拒絕退款' : '全部審查結果'}
      {page.filters.lookup && <>｜編號 {page.filters.lookup}</>}
      {page.filters.from && <>｜起日 {page.filters.from}</>}
      {page.filters.through && <>｜迄日 {page.filters.through}</>}
    </p>}
    {message && <p role="status">{message}</p>}
    {page?.rows.length === 0 && <p>此頁沒有已審退款驗收紀錄。</p>}
    {visibleRefunds.map(refund => <article className="portalCard" key={refund.refund_id} style={{overflowWrap:'anywhere'}}>
      <h3>{refund.title}</h3>
      <dl>
        <dt>退款編號</dt><dd>{refund.refund_id}</dd>
        <dt>訂單編號</dt><dd>{refund.order_id}</dd>
        <dt>爭議紀錄</dt><dd><a href={`?disputeOrder=${encodeURIComponent(refund.order_id)}#dispute-resolution-history`}>查閱此訂單的爭議結案</a></dd>
        <dt>審查結果</dt><dd>{refund.status==='paid' ? '已登錄退款' : '已拒絕退款'}</dd>
        <dt>申請商品退款</dt><dd>{currency.format(refund.product_amount)}</dd>
        <dt>申請運費退款</dt><dd>{currency.format(refund.shipping_amount)}</dd>
        <dt>已登錄退款金額</dt><dd>{currency.format(recordedRefundCents(refund).total / 100)}</dd>
        <dt>退款原因</dt><dd style={{whiteSpace:'pre-wrap'}}>{refund.reason}</dd>
        <dt>查核說明</dt><dd style={{whiteSpace:'pre-wrap'}}>{refund.review_note ?? '未記錄'}</dd>
        {refund.reference && <><dt>退款交易識別碼</dt><dd>{refund.reference}</dd></>}
        <dt>審查時間（台灣時間）</dt>
        <dd><time dateTime={refund.reviewed_at}>{time.format(new Date(refund.reviewed_at))}</time></dd>
      </dl>
    </article>)}
    {!!page?.offset && <button type="button" disabled={busy} onClick={() => void load(page.offset-pageSize,page.filters)}>上一頁退款紀錄</button>}
    {page && page.rows.length>pageSize && <button type="button" disabled={busy} onClick={() => void load(page.offset+pageSize,page.filters)}>下一頁退款紀錄</button>}
  </section>;
}
