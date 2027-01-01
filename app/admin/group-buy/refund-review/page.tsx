'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import DisputeResolutionHistory from './DisputeResolutionHistory';
import DisputeResolutionPreview from './DisputeResolutionPreview';
import RefundPreviewHistory from './RefundPreviewHistory';
import RefundRequest from './RefundRequest';
import SiteHeader from '../../../SiteHeader';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Refund = {
  refund_id: string; order_id: string; title: string; product_amount: number; shipping_amount: number;
  reason: string; review_enabled: boolean;
};

const pageSize = 25;
const currency = new Intl.NumberFormat('zh-TW', {style:'currency',currency:'TWD',maximumFractionDigits:2});
const errors: Record<string,string> = {
  group_buy_refund_amount_mismatch: '銀行退款金額須等於商品與運費退款的合計。',
  group_buy_refund_transfer_confirmation_required: '請先確認實際銀行退款。',
  group_buy_formal_refund_review_closed: '此退款案件未開放登錄。',
  'Manual reconciliation required': '此案件已有核准或已撥款的結算，須人工查核。',
  'Refund already reviewed': '此案件已審查，請重新查詢。',
};

export default function GroupBuyRefundReview() {
  const [ready, setReady] = useState(false);
  const [rows, setRows] = useState<Refund[]>();
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [edit, setEdit] = useState<{id:string;decision:'paid'|'rejected'} | null>(null);
  const active = useRef(false);

  useEffect(() => { setReady(true); }, []);

  async function load(nextOffset: number) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage('');
    setEdit(null);
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_formal_refund_queue_v2',{p_offset:nextOffset});
      if (error) throw error;
      setRows(data ?? []);
      setOffset(nextOffset);
    } catch {
      setRows(undefined);
      setMessage('無法讀取退款案件，請確認團購退款審查權限。');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  async function review(event: FormEvent<HTMLFormElement>, row: Refund) {
    event.preventDefault();
    if (active.current || edit?.id !== row.refund_id) return;
    const fields = new FormData(event.currentTarget);
    const paid = edit.decision === 'paid';
    const note = String(fields.get('note') ?? '').trim();
    const reference = String(fields.get('reference') ?? '').trim();
    if (!note || (paid && (!reference || !fields.has('confirmed')))) {
      setMessage('請填寫查核說明及必要的銀行退款資料。');
      return;
    }
    active.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_review_group_buy_formal_refund_preview_v2', {
        p_refund:row.refund_id,p_decision:edit.decision,p_amount:paid ? Number(fields.get('amount')) : null,
        p_reference:paid ? reference : null,p_note:note,p_confirmed_transfer:fields.has('confirmed'),
      });
      if (error) throw error;
      setEdit(null);
      setRows(undefined);
      setMessage(paid ? '已記錄銀行退款。' : '已記錄拒絕退款。');
    } catch (error) {
      const detail = error as {message?:string;code?:string};
      setMessage(detail.code === '23505' ? '銀行退款交易識別碼已使用。'
        : errors[detail.message ?? ''] ?? '結果尚未確認。請保留原資料重試，或重新查詢。');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <main className="institutionPage">
    <SiteHeader />
    <section className="portalSection"><div className="portalWrap">
      <h1>團購退款審查</h1>
      <p><a className="textRoute" href="/admin/group-buy/review-v2">返回新制團購後台</a></p>
      <section aria-label="待審退款">
      <button type="button" disabled={!ready || busy} onClick={() => void load(0)}>查詢待審退款</button>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>這一頁沒有待審退款。</p>}
      {rows?.slice(0,pageSize).map(row => <article className="portalCard" key={row.refund_id} style={{overflowWrap:'anywhere'}}>
        <h2>{row.title}</h2>
        <dl><dt>訂單編號</dt><dd>{row.order_id}</dd>
          <dt>商品退款</dt><dd>{currency.format(row.product_amount)}</dd>
          <dt>運費退款</dt><dd>{currency.format(row.shipping_amount)}</dd>
          <dt>退款原因</dt><dd>{row.reason}</dd></dl>
        {row.review_enabled && <>
          <button type="button" disabled={busy} onClick={() => setEdit({id:row.refund_id,decision:'paid'})}>登錄銀行退款</button>
          <button type="button" disabled={busy} onClick={() => setEdit({id:row.refund_id,decision:'rejected'})}>拒絕退款</button>
          {edit?.id === row.refund_id && <form key={edit.decision} className="partnerComposerGrid" onSubmit={event => void review(event,row)}>
            {edit.decision === 'paid' && <>
              <label>銀行退款金額<input name="amount" type="number" min="0.01" step="0.01" required disabled={busy}/></label>
              <label>銀行退款交易識別碼<input name="reference" maxLength={160} required disabled={busy}/></label>
              <label><input name="confirmed" type="checkbox" required disabled={busy}/>已查核銀行退款成功</label>
            </>}
            <label>查核說明<textarea name="note" maxLength={2000} required disabled={busy}/></label>
            <button disabled={busy}>{edit.decision === 'paid' ? '確認登錄退款' : '確認拒絕退款'}</button>
          </form>}
        </>}
      </article>)}
      {rows && (offset>0 || rows.length>pageSize) && <nav aria-label="退款審查分頁">
        <button type="button" disabled={busy || offset===0} onClick={() => void load(offset-pageSize)}>上一頁</button>
        <button type="button" disabled={busy || rows.length<=pageSize} onClick={() => void load(offset+pageSize)}>下一頁</button>
      </nav>}
      </section>
      <RefundRequest ready={ready} />
      <RefundPreviewHistory ready={ready} />
      <DisputeResolutionPreview ready={ready} />
      <DisputeResolutionHistory ready={ready} />
    </div></section>
  </main>;
}
