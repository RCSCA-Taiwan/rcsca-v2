'use client';

import {useRef, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Request = {p_order:string;p_request:string;p_evidence:string;p_confirmed:boolean};
const rejections: Record<string,string> = {
  group_buy_clearance_confirmation_required: '請確認已查證交付且適用的爭議期已屆滿。',
  group_buy_clearance_evidence_required: '請填寫交付與爭議期的查證依據。',
  group_buy_delivery_clearance_held: '訂單仍有爭議或退款待處理，請重新查核。',
  group_buy_delivery_clearance_preview_closed: '這筆訂單目前未開放交付查證驗收。',
};

export default function DeliveryClearancePreviewForm({orderId,disabled,onRecorded}: {
  orderId:string;disabled:boolean;onRecorded:() => Promise<void>;
}) {
  const running = useRef(false);
  const [pending,setPending] = useState<Request|null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || running.current) return;
    const fields = new FormData(event.currentTarget);
    const request = pending ?? {
      p_order:orderId,p_request:crypto.randomUUID(),
      p_evidence:String(fields.get('evidence') ?? '').trim(),
      p_confirmed:fields.has('confirmed'),
    };
    running.current = true;
    setPending(request);
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_record_group_buy_delivery_clearance_preview_v2',request);
      if (error?.code === 'P0001') {
        setPending(null);
        setMessage(rejections[error.message] ?? '無法登錄交付查證，請重新查核訂單及權限。');
      } else if (data && !error) {
        setPending(null);
        await onRecorded();
      } else {
        setMessage('結果未確認，可重試原交付查證。');
      }
    } catch {
      setMessage('結果未確認，可重試原交付查證。');
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  return <form aria-label="交付與爭議期查證驗收" onSubmit={event => void submit(event)}>
    <fieldset disabled={disabled || busy || Boolean(pending)}>
      <label>交付與爭議期查證依據<textarea name="evidence" maxLength={2000} required /></label>
      <label><input name="confirmed" type="checkbox" required />已查證交付且適用的爭議期已屆滿</label>
    </fieldset>
    <button type="submit" disabled={disabled || busy}>{pending ? '重試原交付查證' : '登錄交付查證驗收'}</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
