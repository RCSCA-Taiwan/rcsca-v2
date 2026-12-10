'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Estimate = {product_net:number;deduction:number;net_after_deduction:number;shipping_balance:number;held:boolean};
const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});

export default function AgreedDeductionPreview({proposalId}: {proposalId:string}) {
  const [enabled,setEnabled] = useState(false);
  const [estimate,setEstimate] = useState<Estimate|null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_agreed_deduction_preview_v2',
          {p_proposal:proposalId,p_deduction:0});
        if (!cancelled && !error) setEnabled(Boolean(data?.length));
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
      if (data?.[0]) setEstimate(data[0]);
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

  if (!enabled) return null;
  return <section aria-label="其他約定代扣款試算" aria-busy={busy}>
    <h3>其他約定代扣款試算</h3>
    <p>僅供封閉驗收，試算不會儲存或套用至結算快照。</p>
    <form className="partnerComposerGrid" onSubmit={event => void calculate(event)}>
      <label>測試代扣金額<input name="deduction" type="number" min="0" max="999999999999.99"
        step="0.01" required disabled={busy} onChange={() => {setEstimate(null);setMessage('');}} /></label>
      <button disabled={busy}>試算代扣後商品淨額</button>
    </form>
    {estimate && <>
      <dl>
        <dt>代扣前商品淨額</dt><dd>{currency.format(estimate.product_net)}</dd>
        <dt>測試代扣款</dt><dd>{currency.format(estimate.deduction)}</dd>
        <dt>代扣後商品淨額</dt><dd>{currency.format(estimate.net_after_deduction)}</dd>
        <dt>獨立運費餘額</dt><dd>{currency.format(estimate.shipping_balance)}</dd>
      </dl>
      <p role="status">{estimate.held ? '試算商品淨額為負，須暫停並人工核對。' : '已完成代扣款試算。'}</p>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
