'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {csvCell} from '../../../../lib/spreadsheet-csv.mjs';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Approval = {approval_enabled:boolean;approved_at:string|null;note:string|null;payout_enabled:boolean;
  payout_confirmed_at:string|null;payout_amount:number|null;payout_reference:string|null;expected_payout_amount:number|null};
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function SettlementApprovalPreview({proposalId,snapshotId,current,productNet}: {
  proposalId:string;snapshotId:string;current:boolean;productNet:number;
}) {
  const [approval,setApproval] = useState<Approval | null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_settlement_approval_preview_v4',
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
      const receipt = await client.rpc('admin_group_buy_settlement_approval_preview_v4',ids);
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

  async function recordPayout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || !current || !approval?.payout_enabled) return;
    const fields = new FormData(event.currentTarget);
    const zero = approval.expected_payout_amount === 0;
    const amount = zero ? 0 : Number(fields.get('amount'));
    const reference = String(fields.get('reference') ?? '').trim();
    active.current = true;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const ids = {p_proposal:proposalId,p_snapshot:snapshotId};
      const {error} = await client.rpc('admin_confirm_group_buy_payout_preview_v2',{
        ...ids,p_amount:amount,p_reference:reference,
      });
      if (error) throw error;
      const receipt = await client.rpc('admin_group_buy_settlement_approval_preview_v4',ids);
      if (!receipt.error && receipt.data?.[0]) setApproval(receipt.data[0]);
      setMessage(receipt.error ? '已記錄驗收，請重新讀取快照。' : zero ? '已記錄商品零額結案驗收。' : '已記錄撥款驗收。');
    } catch (error) {
      const code = (error as {message?:string;code?:string});
      setMessage(code.message === 'group_buy_payout_preview_amount_mismatch' ? '測試撥款金額須等於核准的商品淨額。'
        : code.message === 'group_buy_settlement_approval_snapshot_stale' ? '快照已過時，請重新查核。'
        : code.code === '23505' ? '此測試交易識別碼已使用。'
        : '無法確認撥款驗收結果。請保留原資料重試或重新查詢。');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function downloadPayoutReceipt() {
    if (!approval?.payout_confirmed_at || approval.payout_amount === null) return;
    const rows = [
      ['項目','封閉驗收紀錄'],
      ['檔次編號',proposalId],
      ['快照編號',snapshotId],
      ['驗收方式',approval.payout_amount === 0 ? '商品零額，無銀行交易' : '測試撥款'],
      ['驗收時間（ISO 8601）',approval.payout_confirmed_at],
      ['幣別','TWD'],
      ['測試商品撥款金額',approval.payout_amount],
      ['測試交易識別碼',approval.payout_reference],
    ];
    const csv = '\uFEFF' + rows.map(row => row.map(value =>
      typeof value === 'number' ? String(value) : csvCell(value)
    ).join(',')).join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `group-buy-payout-preview-${snapshotId}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url),1000);
  }

  if (!approval?.approved_at && (!approval?.approval_enabled || !current)) return null;
  const expected = approval.expected_payout_amount;
  return <section aria-label="結算核准驗收">
    <h4>結算核准驗收</h4>
    <p>驗收紀錄不會建立正式結算或撥款。</p>
    {current && expected !== null && expected !== productNet && <p>代扣後測試商品撥款金額 NT$ {expected}</p>}
    {current && expected !== null && expected<0 && <p>代扣後商品淨額為負，須人工核對。</p>}
    {approval.approved_at ? <>
      <p>驗收核准時間 {time.format(new Date(approval.approved_at))}</p>
      <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{approval.note}</p>
    </> : current && <form className="partnerComposerGrid" onSubmit={event => void submit(event)}>
      <label>核准驗收說明<textarea name="note" required maxLength={2000} disabled={busy}/></label>
      <button disabled={busy}>記錄結算核准驗收</button>
    </form>}
    {approval.payout_confirmed_at ? <><dl>
      <dt>撥款驗收時間</dt><dd>{time.format(new Date(approval.payout_confirmed_at))}</dd>
      <dt>測試商品撥款金額</dt><dd>NT$ {approval.payout_amount}</dd>
      {approval.payout_reference
        ? <><dt>測試交易識別碼</dt><dd style={{overflowWrap:'anywhere'}}>{approval.payout_reference}</dd></>
        : <><dt>結案方式</dt><dd>商品零額，無銀行交易</dd></>}
    </dl>
      <button type="button" onClick={downloadPayoutReceipt}>下載撥款驗收紀錄 CSV</button>
    </> : current && approval.payout_enabled && (
      <form className="partnerComposerGrid" onSubmit={event => void recordPayout(event)}>
        {expected === 0 ? <p>商品淨額為零，運費仍獨立查核。</p> : <>
        <label>測試商品撥款金額<input name="amount" type="number" required min="0.01" step="0.01" disabled={busy}/></label>
        <label>測試交易識別碼<input name="reference" required pattern={String.raw`TEST-[A-Za-z0-9_\-]{1,64}`}
          maxLength={69} placeholder="TEST- 開頭" disabled={busy}/></label>
        </>}
        <button disabled={busy}>{expected === 0 ? '記錄商品零額結案驗收' : '記錄撥款驗收'}</button>
      </form>
    )}
    {message && <p role="status">{message}</p>}
  </section>;
}
