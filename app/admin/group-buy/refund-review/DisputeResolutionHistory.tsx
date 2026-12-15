'use client';

import {useCallback, useEffect, useRef, useState, type FormEvent} from 'react';
import {csvCell} from '../../../../lib/spreadsheet-csv.mjs';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Resolution = {dispute_id:string;order_id:string;title:string;reason:string;resolution:string;resolved_at:string};
const pageSize = 25;
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function DisputeResolutionHistory({ready}: {ready:boolean}) {
  const lookupInput = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  const [page,setPage] = useState<{rows:Resolution[];offset:number;lookup:string}|null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  const load = useCallback(async (offset:number,lookup:string) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_dispute_resolution_history_v3',{p_offset:offset,p_lookup:lookup});
      if (error) throw error;
      setPage({rows:data ?? [],offset,lookup});
    } catch (error) {
      setPage(null);
      setMessage((error as {message?:string})?.message === 'group_buy_dispute_history_invalid_lookup'
        ? '請輸入完整的爭議編號或訂單編號。' : '無法查詢結案紀錄，請確認團購爭議處理權限。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  },[]);

  useEffect(() => {
    if (!ready) return;
    const order = new URLSearchParams(window.location.search).get('disputeOrder');
    if (!order || !lookupInput.current) return;
    lookupInput.current.value = order;
    void load(0,order);
  },[ready,load]);

  function search(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lookup = String(new FormData(event.currentTarget).get('lookup')).trim();
    void load(0,lookup);
  }

  function resetSearch() {
    const url = new URL(window.location.href);
    if (url.searchParams.has('disputeOrder')) {
      url.searchParams.delete('disputeOrder');
      window.history.replaceState(window.history.state,'',url);
    }
    void load(0,'');
  }

  function downloadPage() {
    if (!ready || !page?.rows.length || running.current) return;
    const rows = [
      ['檔次名稱','爭議編號','訂單編號','原申訴','結案說明','結案時間（ISO 8601）'],
      ...page.rows.slice(0,pageSize).map(dispute => [
        dispute.title,dispute.dispute_id,dispute.order_id,dispute.reason,dispute.resolution,dispute.resolved_at,
      ]),
    ];
    const csv = '\uFEFF' + rows.map(row => row.map(value => csvCell(value)).join(',')).join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `group-buy-dispute-resolution-history-page-${page.offset/pageSize+1}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url),1000);
  }

  return <section id="dispute-resolution-history" aria-label="團購爭議結案紀錄" aria-busy={busy}>
    <h2>團購爭議結案紀錄</h2>
    <form className="partnerComposerGrid" onSubmit={search} onReset={resetSearch}>
      <label>爭議編號或訂單編號<input ref={lookupInput} name="lookup" disabled={!ready || busy} /></label>
      <button disabled={!ready || busy}>查詢已結案爭議</button>
      <button type="reset" disabled={!ready || busy}>清除爭議篩選</button>
    </form>
    {!!page?.rows.length && <button type="button" disabled={!ready || busy} onClick={downloadPage}>
      下載此頁爭議結案 CSV
    </button>}
    {page && !busy && <p>{page.lookup ? `查詢編號：${page.lookup}` : '查詢結果：全部結案紀錄'}</p>}
    {message && <p role="status">{message}</p>}
    {page?.rows.length === 0 && <p>此頁沒有已結案的驗收爭議。</p>}
    {page?.rows.slice(0,pageSize).map(dispute => <article className="portalCard" key={dispute.dispute_id} style={{overflowWrap:'anywhere'}}>
      <h3>{dispute.title}</h3>
      <dl>
        <dt>爭議編號</dt><dd>{dispute.dispute_id}</dd>
        <dt>訂單編號</dt><dd>{dispute.order_id}</dd>
        <dt>退款紀錄</dt><dd><a href={`?refundOrder=${encodeURIComponent(dispute.order_id)}#reviewed-refund-history`}>查閱此訂單的已審退款</a></dd>
        <dt>原申訴</dt><dd style={{whiteSpace:'pre-wrap'}}>{dispute.reason}</dd>
        <dt>結案說明</dt><dd style={{whiteSpace:'pre-wrap'}}>{dispute.resolution}</dd>
        <dt>結案時間（台灣時間）</dt>
        <dd><time dateTime={dispute.resolved_at}>{time.format(new Date(dispute.resolved_at))}</time></dd>
      </dl>
    </article>)}
    {!!page?.offset && <button type="button" disabled={busy} onClick={() => void load(page.offset-pageSize,page.lookup)}>上一頁結案紀錄</button>}
    {page && page.rows.length>pageSize && <button type="button" disabled={busy} onClick={() => void load(page.offset+pageSize,page.lookup)}>下一頁結案紀錄</button>}
  </section>;
}
