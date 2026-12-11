'use client';

import {useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Resolution = {dispute_id:string;order_id:string;title:string;reason:string;resolution:string;resolved_at:string};
const pageSize = 25;
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function DisputeResolutionHistory({ready}: {ready:boolean}) {
  const running = useRef(false);
  const [page,setPage] = useState<{rows:Resolution[];offset:number}|null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  async function load(offset:number) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_dispute_resolution_history_v2',{p_offset:offset});
      if (error) throw error;
      setPage({rows:data ?? [],offset});
    } catch {
      setPage(null);
      setMessage('無法查詢結案紀錄，請確認團購爭議處理權限。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <section aria-label="團購爭議結案紀錄" aria-busy={busy}>
    <h2>團購爭議結案紀錄</h2>
    <button type="button" disabled={!ready || busy} onClick={() => void load(0)}>查詢已結案爭議</button>
    {message && <p role="status">{message}</p>}
    {page?.rows.length === 0 && <p>此頁沒有已結案的驗收爭議。</p>}
    {page?.rows.slice(0,pageSize).map(dispute => <article className="portalCard" key={dispute.dispute_id} style={{overflowWrap:'anywhere'}}>
      <h3>{dispute.title}</h3>
      <dl>
        <dt>訂單編號</dt><dd>{dispute.order_id}</dd>
        <dt>原申訴</dt><dd style={{whiteSpace:'pre-wrap'}}>{dispute.reason}</dd>
        <dt>結案說明</dt><dd style={{whiteSpace:'pre-wrap'}}>{dispute.resolution}</dd>
        <dt>結案時間（台灣時間）</dt>
        <dd><time dateTime={dispute.resolved_at}>{time.format(new Date(dispute.resolved_at))}</time></dd>
      </dl>
    </article>)}
    {!!page?.offset && <button type="button" disabled={busy} onClick={() => void load(page.offset-pageSize)}>上一頁結案紀錄</button>}
    {page && page.rows.length>pageSize && <button type="button" disabled={busy} onClick={() => void load(page.offset+pageSize)}>下一頁結案紀錄</button>}
  </section>;
}
