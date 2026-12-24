'use client';

import {useEffect,useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Entry = {id:string;recorded_at:string;product_net:number;deduction_snapshot_id:string|null;note:string};
const pageSize = 25;
const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});
const dateTime = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function NegativeBalanceHistory({proposalId}: {proposalId:string}) {
  const [page,setPage] = useState<{rows:Entry[];offset:number}|null>(null);
  const [offset,setOffset] = useState(0);
  const [retry,setRetry] = useState(0);
  const [failed,setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_negative_balance_history_v2',
          {p_proposal:proposalId,p_offset:offset});
        if (error) throw error;
        if (!cancelled) {
          setPage({rows:data ?? [],offset});
          setFailed(false);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
  },[proposalId,offset,retry]);

  if (!page?.rows.length && !page?.offset && !failed) return null;

  const pending = page?.offset !== offset && !failed;
  return <section aria-label="歷次負額核對紀錄" aria-busy={pending}>
    <details>
      <summary>歷次負額核對紀錄</summary>
      {failed ? <>
        <p role="status">無法讀取負額核對紀錄。</p>
        <button type="button" onClick={() => {setFailed(false);setRetry(value => value+1);}}>重試讀取</button>
      </> : page && <>
        <ol>{page.rows.slice(0,pageSize).map(entry => <li key={entry.id}>
          <dl>
            <dt>核對時間（台灣時間）</dt>
            <dd><time dateTime={entry.recorded_at}>{dateTime.format(new Date(entry.recorded_at))}</time></dd>
            <dt>{entry.deduction_snapshot_id ? '代扣後商品淨額' : '商品淨額'}</dt>
            <dd>{currency.format(entry.product_net)}</dd>
            {entry.deduction_snapshot_id && <>
              <dt>結算快照編號</dt><dd style={{overflowWrap:'anywhere'}}>{entry.deduction_snapshot_id}</dd>
            </>}
            <dt>人工核對說明</dt><dd style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{entry.note}</dd>
          </dl>
        </li>)}</ol>
        {!page.rows.length && <p>此頁沒有負額核對紀錄。</p>}
        {page.offset>0 && <button type="button" disabled={pending} onClick={() => setOffset(page.offset-pageSize)}>上一頁負額核對</button>}
        {page.rows.length>pageSize && <button type="button" disabled={pending} onClick={() => setOffset(page.offset+pageSize)}>下一頁負額核對</button>}
      </>}
    </details>
  </section>;
}
