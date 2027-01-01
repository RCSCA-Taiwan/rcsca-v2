'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Estimate = {product_net:number;deduction:number;net_after_deduction:number;shipping_balance:number;held:boolean};
type Evidence = Omit<Estimate,'held'> & {recorded_at:string;evidence:string};
const time = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});
const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});

const pageSize = 25;

function EvidenceDetails({evidence,label}: {evidence:Evidence;label?:string}) {
  return <dl aria-label={label}>
    <dt>登錄時間（台灣時間）</dt>
    <dd><time dateTime={evidence.recorded_at}>{time.format(new Date(evidence.recorded_at))}</time></dd>
    <dt>代扣前商品淨額</dt><dd>{currency.format(evidence.product_net)}</dd>
    <dt>測試代扣款</dt><dd>{currency.format(evidence.deduction)}</dd>
    <dt>代扣後商品淨額</dt><dd>{currency.format(evidence.net_after_deduction)}</dd>
    <dt>獨立運費餘額</dt><dd>{currency.format(evidence.shipping_balance)}</dd>
    <dt>事先約定的查核依據</dt><dd style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{evidence.evidence}</dd>
  </dl>;
}

export default function AgreedDeductionPreview({proposalId,snapshotId,current}: {proposalId:string;snapshotId:string|null;current:boolean}) {
  const [linked,setLinked] = useState<string|null>(null);
  const [enabled,setEnabled] = useState(false);
  const [estimate,setEstimate] = useState<(Estimate & {requestId:string})|null>(null);
  const [history,setHistory] = useState<{rows:(Evidence & {request_id:string})[];offset:number}|null>(null);
  const [evidence,setEvidence] = useState<Evidence|null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const client = getFulfillmentClient();
        const [preview,history] = await Promise.all([
          client.rpc('admin_group_buy_agreed_deduction_preview_v2',{p_proposal:proposalId,p_deduction:0}),
          client.rpc('admin_group_buy_agreed_deduction_evidence_preview_v2',{p_proposal:proposalId}),
        ]);
        if (!cancelled) {
          if (!preview.error) setEnabled(Boolean(preview.data?.length));
          if (!history.error) setEvidence(history.data?.[0] ?? null);
        }
      } catch {
        if (!cancelled) setEnabled(false);
      }
    })();
    return () => { cancelled = true; };
  },[proposalId]);

  async function calculate(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
    const amount = Number(new FormData(event.currentTarget).get('deduction'));
    running.current = true;
    setBusy(true);
    setEstimate(null);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_agreed_deduction_preview_v2',
        {p_proposal:proposalId,p_deduction:amount});
      if (error) throw error;
      if (data?.[0]) setEstimate({...data[0],requestId:crypto.randomUUID()});
      else setMessage('檔次目前無法試算，請重新查詢結算資料。');
    } catch (error) {
      setMessage((error as {message?:string})?.message === 'group_buy_agreed_deduction_invalid_amount'
        ? '請輸入有效的非負代扣金額，最多兩位小數。'
        : '無法讀取試算結果，請重新查詢結算資料。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!estimate || running.current) return;
    const note = String(new FormData(event.currentTarget).get('evidence') ?? '').trim();
    if (!note) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const {error} = await client.rpc('admin_record_group_buy_agreed_deduction_evidence_preview_v2',{
        p_proposal:proposalId,p_request:estimate.requestId,p_deduction:estimate.deduction,
        p_expected_product_net:estimate.product_net,p_expected_shipping_balance:estimate.shipping_balance,p_evidence:note,
      });
      if (error) throw error;
      setEstimate(null);
      setHistory(null);
      const receipt = await client.rpc('admin_group_buy_agreed_deduction_evidence_preview_v2',{p_proposal:proposalId});
      if (!receipt.error) setEvidence(receipt.data?.[0] ?? null);
      setMessage(receipt.error ? '已登錄查核依據，請重新查詢檔次。' : '已登錄代扣款查核依據。');
    } catch (error) {
      const code = (error as {message?:string})?.message;
      if (code === 'group_buy_agreed_deduction_estimate_changed') {
        setEstimate(null);
        setMessage('商品淨額或運費資料已變更，請重新試算。');
      } else {
        setMessage('無法確認登錄結果，請保留原說明重試或重新查詢檔次。');
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function loadHistory(offset:number) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const [records,link] = await Promise.all([
        client.rpc('admin_group_buy_agreed_deduction_evidence_history_v2',{p_proposal:proposalId,p_offset:offset}),
        snapshotId ? client.rpc('admin_group_buy_deduction_snapshot_link_preview_v2',{p_proposal:proposalId,p_snapshot:snapshotId}) : null,
      ]);
      if (records.error || link?.error) throw records.error ?? link?.error;
      setHistory({rows:records.data ?? [],offset});
      setLinked(link?.data ?? null);
    } catch {
      setHistory(null);
      setMessage('無法讀取歷次代扣款查核紀錄，請重新查詢檔次。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function linkSnapshot(requestId:string) {
    if (!snapshotId || !current || running.current || linked) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_link_group_buy_deduction_snapshot_preview_v2',
        {p_proposal:proposalId,p_snapshot:snapshotId,p_request:requestId});
      if (error || !data) throw error ?? new Error('Missing snapshot link');
      setLinked(data);
      setMessage('已保存代扣款與快照的驗收關聯。');
    } catch (error) {
      const code = (error as {message?:string})?.message;
      setMessage(code === 'group_buy_settlement_approval_snapshot_stale' ? '快照已變更，請重新查詢檔次。'
        : code === 'group_buy_deduction_snapshot_already_approved' ? '快照已核准，無法新增代扣款關聯。'
        : code === 'group_buy_deduction_snapshot_amount_mismatch' ? '代扣查核紀錄與快照的金額基準不同。'
        : '無法確認關聯，請重新查詢歷次代扣款查核。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (!enabled && !evidence) return null;
  return <section aria-label="其他約定代扣款試算" aria-busy={busy}>
    <h3>其他約定代扣款試算</h3>
    <p>僅供封閉驗收，查核紀錄與結算快照、撥款分開。</p>
    {enabled && <form className="partnerComposerGrid" onSubmit={event => void calculate(event)}>
      <label>測試代扣金額<input name="deduction" type="number" min="0" max="999999999999.99"
        step="0.01" required disabled={busy} onChange={() => {setEstimate(null);setMessage('');}} /></label>
      <button disabled={busy}>試算代扣後商品淨額</button>
    </form>}
    {estimate && <>
      <dl>
        <dt>代扣前商品淨額</dt><dd>{currency.format(estimate.product_net)}</dd>
        <dt>測試代扣款</dt><dd>{currency.format(estimate.deduction)}</dd>
        <dt>代扣後商品淨額</dt><dd>{currency.format(estimate.net_after_deduction)}</dd>
        <dt>獨立運費餘額</dt><dd>{currency.format(estimate.shipping_balance)}</dd>
      </dl>
      <p role="status">{estimate.held ? '試算商品淨額為負，須暫停並人工核對。' : '已完成代扣款試算。'}</p>
      {estimate.deduction>0 && <form className="partnerComposerGrid" onSubmit={event => void save(event)}>
        <label>事先約定的查核依據<textarea name="evidence" required maxLength={2000} disabled={busy} /></label>
        <button disabled={busy}>保存代扣款查核依據</button>
      </form>}
    </>}
    {evidence && <EvidenceDetails evidence={evidence} label="最近代扣款查核紀錄" />}
    {evidence && <section aria-label="歷次代扣款查核紀錄">
      <button type="button" disabled={busy} onClick={() => void loadHistory(0)}>查詢歷次代扣款查核</button>
      {history && (history.rows.length ? <ol>{history.rows.slice(0,pageSize).map(item => <li key={item.request_id}>
        <EvidenceDetails evidence={item} />
        {linked===item.request_id ? <p>已連結目前顯示的結算快照</p> :
          current && snapshotId && !linked && <button type="button" disabled={busy || Boolean(estimate)}
            onClick={() => void linkSnapshot(item.request_id)}>連結目前快照以驗收</button>}
      </li>)}</ol> : <p>此頁沒有代扣款查核紀錄。</p>)}
      {!!history?.offset && <button type="button" disabled={busy}
        onClick={() => void loadHistory(history.offset-pageSize)}>上一頁代扣款查核</button>}
      {history && history.rows.length>pageSize && <button type="button" disabled={busy}
        onClick={() => void loadHistory(history.offset+pageSize)}>下一頁代扣款查核</button>}
    </section>}
    {message && <p role="status">{message}</p>}
  </section>;
}
