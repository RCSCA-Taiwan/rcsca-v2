'use client';

import {useRef, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Candidate = {dispute_id:string;order_id:string;title:string;reason:string;product_remaining:number;shipping_remaining:number};

const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});

export default function RefundRequest({ready}: {ready:boolean}) {
  const [rows,setRows] = useState<Candidate[]>();
  const [offset,setOffset] = useState(0);
  const [selected,setSelected] = useState('');
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const active = useRef(false);
  const request = useRef<{payload:string;id:string} | null>(null);

  async function load(nextOffset: number) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage('');
    setSelected('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_refund_request_candidates_v2',{p_offset:nextOffset});
      if (error) throw error;
      setRows(data ?? []);
      setOffset(nextOffset);
    } catch {
      setRows(undefined);
      setMessage('無法讀取可申請退款的案件，請確認退款審查權限。');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>, dispute: string) {
    event.preventDefault();
    if (active.current) return;
    const fields = new FormData(event.currentTarget);
    const args = {p_dispute:dispute,p_product:Number(fields.get('product')),
      p_shipping:Number(fields.get('shipping')),p_note:String(fields.get('note') ?? '').trim()};
    if (!args.p_note || args.p_product+args.p_shipping<=0) {
      setMessage('請填寫大於零的退款合計及申請原因。');
      return;
    }
    const payload = JSON.stringify(args);
    if (request.current?.payload !== payload) request.current = {payload,id:crypto.randomUUID()};
    active.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_request_group_buy_formal_refund_preview_v2',
        {...args,p_request:request.current.id});
      if (error) throw error;
      request.current = null;
      setRows(undefined);
      setSelected('');
      setMessage('已建立待審退款。');
    } catch (error) {
      const code = (error as {message?:string})?.message;
      setMessage(code === 'Refund exceeds receipts' ? '退款超過剩餘可退的商品或運費金額。'
        : '無法確認退款申請。請保留原資料重試，或重新查詢案件。');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <section aria-labelledby="group-buy-refund-request">
    <h2 id="group-buy-refund-request">建立待審退款</h2>
    <button type="button" disabled={!ready || busy} onClick={() => void load(0)}>查詢可申請退款的爭議</button>
    {message && <p role="status">{message}</p>}
    {rows?.length===0 && <p>目前沒有可申請退款的爭議。</p>}
    {rows?.slice(0,25).map(row => <article className="portalCard" key={row.dispute_id} style={{overflowWrap:'anywhere'}}>
      <h3>{row.title}</h3>
      <p>訂單編號 {row.order_id}</p>
      <p>爭議說明 {row.reason}</p>
      <p>商品可退 {currency.format(row.product_remaining)} · 運費可退 {currency.format(row.shipping_remaining)}</p>
      {selected===row.dispute_id ? (
        <form className="partnerComposerGrid" onSubmit={event => void submit(event,row.dispute_id)}>
          <label>申請商品退款<input name="product" type="number" min="0" max={row.product_remaining} step="0.01" defaultValue={0} required disabled={busy}/></label>
          <label>申請運費退款<input name="shipping" type="number" min="0" max={row.shipping_remaining} step="0.01" defaultValue={0} required disabled={busy}/></label>
          <label>申請退款原因<textarea name="note" maxLength={2000} required disabled={busy}/></label>
          <button disabled={busy}>送出退款申請</button>
        </form>
      ) : <button type="button" disabled={busy} onClick={() => setSelected(row.dispute_id)}>填寫退款申請</button>}
    </article>)}
    {rows && (offset>0 || rows.length>25) && <nav aria-label="退款申請分頁">
      <button type="button" disabled={busy || offset===0} onClick={() => void load(offset-25)}>上一頁</button>
      <button type="button" disabled={busy || rows.length<=25} onClick={() => void load(offset+25)}>下一頁</button>
    </nav>}
  </section>;
}
