'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Approval = {approval_enabled:boolean;approved_at:string|null;note:string|null};
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function SettlementApprovalPreview({proposalId,snapshotId,current}: {
  proposalId:string;snapshotId:string;current:boolean;
}) {
  const [approval,setApproval] = useState<Approval | null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_settlement_approval_preview_v2',
          {p_proposal:proposalId,p_snapshot:snapshotId});
        if (!cancelled && !error) setApproval(data?.[0] ?? null);
      } catch {
        if (!cancelled) setApproval(null);
      }
    })();
    return () => { cancelled = true; };
  },[proposalId,snapshotId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = String(new FormData(event.currentTarget).get('note') ?? '').trim();
    if (active.current || !current || !note) return;
    active.current = true;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const ids = {p_proposal:proposalId,p_snapshot:snapshotId};
      const {error} = await client.rpc('admin_approve_group_buy_settlement_preview_v2',{...ids,p_note:note});
      if (error) throw error;
      const receipt = await client.rpc('admin_group_buy_settlement_approval_preview_v2',ids);
      if (!receipt.error && receipt.data?.[0]) setApproval(receipt.data[0]);
      setMessage(receipt.error ? '已記錄核准驗收，請重新讀取快照查閱紀錄。' : '已記錄結算核准驗收。');
    } catch (error) {
      const code = (error as {message?:string})?.message;
      setMessage(code === 'group_buy_settlement_approval_snapshot_stale'
        ? '快照已過時，請重新查核並保存最新快照。'
        : '無法確認核准驗收結果。請保留原說明重試或重新查詢。');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  if (!approval?.approved_at && (!approval?.approval_enabled || !current)) return null;
  return <section aria-label="結算核准驗收">
    <h4>結算核准驗收</h4>
    <p>驗收紀錄不會建立正式結算或撥款。</p>
    {approval.approved_at ? <>
      <p>驗收核准時間 {time.format(new Date(approval.approved_at))}</p>
      <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{approval.note}</p>
    </> : current && <form className="partnerComposerGrid" onSubmit={event => void submit(event)}>
      <label>核准驗收說明<textarea name="note" required maxLength={2000} disabled={busy}/></label>
      <button disabled={busy}>記錄結算核准驗收</button>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}
