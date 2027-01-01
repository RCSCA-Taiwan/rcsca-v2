'use client';

import {useRef, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Dispute = {dispute_id:string;order_id:string;title:string;reason:string;pending_refund:boolean};
const pageSize = 25;

export default function DisputeResolutionPreview({ready}: {ready:boolean}) {
  const active = useRef(false);
  const [page,setPage] = useState<{rows:Dispute[];offset:number}>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  async function load(offset:number) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_dispute_resolution_queue_v2',{p_offset:offset});
      if (error) throw error;
      setPage({rows:data ?? [],offset});
    } catch {
      setPage(undefined);
      setMessage('無法查詢爭議，請確認團購爭議處理權限。');
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  async function resolve(event:FormEvent<HTMLFormElement>, dispute:Dispute) {
    event.preventDefault();
    if (active.current || dispute.pending_refund) return;
    const resolution = String(new FormData(event.currentTarget).get('resolution') ?? '').trim();
    if (!resolution) return;
    active.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_resolve_group_buy_formal_dispute_preview_v2',{
        p_dispute:dispute.dispute_id,p_resolution:resolution,
      });
      if (error) throw error;
      setPage(current => current && {...current,rows:current.rows.filter(row => row.dispute_id!==dispute.dispute_id)});
      setMessage('已登錄爭議結案驗收。');
    } catch (error) {
      const code = (error as {message?:string})?.message;
      setMessage(code === 'Pending refund' ? '此訂單仍有待審退款，請先完成退款審查。'
        : code === 'Dispute already resolved' ? '此案件已有結論，請重新查詢。'
        : '結案結果未確認，請保留原說明重試或重新查詢。');
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  return <section aria-label="團購爭議結案驗收" aria-busy={busy}>
    <h2>團購爭議結案驗收</h2>
    <button type="button" disabled={!ready || busy} onClick={() => void load(0)}>查詢待結案爭議</button>
    {message && <p role="status">{message}</p>}
    {page?.rows.length === 0 && <p>此頁沒有待結案的驗收爭議。</p>}
    {page?.rows.slice(0,pageSize).map(dispute => <article className="portalCard" key={dispute.dispute_id} style={{overflowWrap:'anywhere'}}>
      <h3>{dispute.title}</h3>
      <p>訂單 {dispute.order_id}</p>
      <p style={{whiteSpace:'pre-wrap'}}>{dispute.reason}</p>
      {dispute.pending_refund ? <p>有待審退款，須先完成退款審查。</p>
        : <form className="partnerComposerGrid" onSubmit={event => void resolve(event,dispute)}>
          <label>爭議結案說明<textarea name="resolution" maxLength={2000} required disabled={busy}/></label>
          <button disabled={busy}>登錄爭議結案驗收</button>
        </form>}
    </article>)}
    {!!page?.offset && <button type="button" disabled={busy} onClick={() => void load(page.offset-pageSize)}>上一頁爭議</button>}
    {page && page.rows.length>pageSize && <button type="button" disabled={busy} onClick={() => void load(page.offset+pageSize)}>下一頁爭議</button>}
  </section>;
}
