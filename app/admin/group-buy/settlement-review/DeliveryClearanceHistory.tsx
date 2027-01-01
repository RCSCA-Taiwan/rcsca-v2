'use client';

import {useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Clearance = {order_id:string;delivered_at:string|null;confirmed_at:string;evidence:string};
const pageSize = 25;
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function DeliveryClearanceHistory({proposalId,disabled}: {proposalId:string;disabled:boolean}) {
  const running = useRef(false);
  const [page,setPage] = useState<{clearances:Clearance[];offset:number;hasMore:boolean}|null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  async function load(offset:number) {
    if (disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_delivery_clearance_history_v2',
        {p_proposal:proposalId,p_offset:offset});
      if (error) throw error;
      setPage({clearances:(data ?? []).slice(0,pageSize),offset,hasMore:(data?.length ?? 0)>pageSize});
    } catch {
      setPage(null);
      setMessage('無法讀取交付查證紀錄，請確認結算權限後重試。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <section aria-label="交付查證紀錄" aria-busy={busy}>
    <h3>交付查證紀錄</h3>
    <button type="button" disabled={disabled || busy} onClick={() => void load(0)}>查詢交付查證紀錄</button>
    {message && <p role="alert">{message}</p>}
    {page && (page.clearances.length ? <ul>{page.clearances.map(clearance => <li key={clearance.order_id}>
      <p style={{overflowWrap:'anywhere'}}>訂單 {clearance.order_id}</p>
      <dl>
        <dt>交付時間（台灣時間）</dt>
        <dd>{clearance.delivered_at
          ? <time dateTime={clearance.delivered_at}>{time.format(new Date(clearance.delivered_at))}</time>
          : '未記錄'}</dd>
        <dt>查證時間（台灣時間）</dt>
        <dd><time dateTime={clearance.confirmed_at}>{time.format(new Date(clearance.confirmed_at))}</time></dd>
        <dt>交付與爭議期查證依據</dt>
        <dd style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{clearance.evidence}</dd>
      </dl>
    </li>)}</ul> : <p>此頁沒有交付查證紀錄。</p>)}
    {!!page?.offset && <button type="button" disabled={disabled || busy} onClick={() => void load(page.offset-pageSize)}>上一頁交付查證</button>}
    {page?.hasMore && <button type="button" disabled={disabled || busy} onClick={() => void load(page.offset+pageSize)}>下一頁交付查證</button>}
  </section>;
}
