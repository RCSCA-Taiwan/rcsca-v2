'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import type {Json} from '../../../../lib/database.types';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Receipt = {recorded_at:string|null;note:string|null;product_net:number|null;matches_current:boolean};
const taipeiTime = new Intl.DateTimeFormat('zh-TW',{
  dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei',
});

export default function NegativeBalancePreview({proposalId,review,disabled,onRecorded}: {
  proposalId:string;review:Json;disabled:boolean;onRecorded:() => Promise<void>;
}) {
  const [receipt,setReceipt] = useState<Receipt|null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const saving = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_negative_balance_preview_v2',
          {p_proposal:proposalId,p_expected_review:review});
        if (error) throw error;
        if (!cancelled) setReceipt(data?.[0] ?? null);
      } catch {
        if (!cancelled) setMessage('無法讀取負額人工核對紀錄，請重新查詢檔次。');
      }
    })();
    return () => { cancelled = true; };
  },[proposalId,review]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = String(new FormData(event.currentTarget).get('note') ?? '').trim();
    if (saving.current || disabled || !note) return;
    saving.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_record_group_buy_negative_balance_preview_v2',
        {p_proposal:proposalId,p_expected_review:review,p_note:note});
      if (error) throw error;
      await onRecorded();
    } catch (error) {
      const code = (error as {message?:string})?.message;
      setMessage(code === 'group_buy_negative_balance_review_changed' || code === 'group_buy_negative_balance_already_recorded'
        ? '查核結果或紀錄已更新，請重新查詢檔次。'
        : '無法確認核對驗收結果。請保留原說明重試或重新查詢。');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (!receipt && !message) return null;
  return <section aria-label="負額人工核對驗收">
    <h3>負額人工核對驗收</h3>
    <p>商品淨額為負，結算暫停。可登錄人工核對說明，檔次仍維持暫停。</p>
    {receipt?.recorded_at && <dl>
      <dt>核對時間（台灣時間）</dt>
      <dd><time dateTime={receipt.recorded_at}>{taipeiTime.format(new Date(receipt.recorded_at))}</time></dd>
      <dt>核對時商品淨額</dt><dd>NT$ {receipt.product_net}</dd>
      <dt>核對說明</dt><dd style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{receipt.note}</dd>
      {!receipt.matches_current && <><dt>紀錄狀態</dt><dd>查核資料已改變，須重新核對</dd></>}
    </dl>}
    {receipt && !receipt.matches_current && <form className="partnerComposerGrid" onSubmit={event => void submit(event)}>
      <label>負額核對說明<textarea name="note" required maxLength={2000} disabled={disabled || busy}/></label>
      <button disabled={disabled || busy}>記錄負額人工核對驗收</button>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}
