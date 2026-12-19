'use client';

import {useRef, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Request = {p_proposal: string; p_request: string; p_received: number; p_refunded: number; p_evidence: string};
const rejectionMessages: Record<string, string> = {
  group_buy_shipping_reconciliation_amount_mismatch: '輸入金額與核實帳本不符，請核對後再送出。',
  group_buy_shipping_reconciliation_held: '目前仍有結算阻擋，請重新查核。',
  group_buy_settlement_staff_required: '目前帳號沒有運費核對權限。',
  group_buy_shipping_evidence_required: '請檢查實收、退款及核對依據。',
};

export default function ShippingReconciliationForm({proposalId, disabled, onRecorded}: {
  proposalId: string; disabled: boolean; onRecorded: () => Promise<void>;
}) {
  const running = useRef(false);
  const [pending, setPending] = useState<Request | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || running.current) return;
    const fields = new FormData(event.currentTarget);
    const request = pending ?? {
      p_proposal: proposalId, p_request: crypto.randomUUID(),
      p_received: Number(fields.get('received')), p_refunded: Number(fields.get('refunded')),
      p_evidence: String(fields.get('evidence') ?? '').trim(),
    };
    if (!request.p_evidence) {
      setMessage('請填寫核對依據。');
      return;
    }
    running.current = true;
    setPending(request);
    setBusy(true);
    setMessage('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_record_group_buy_shipping_reconciliation_v2',request);
      if (error?.code === 'P0001') {
        setPending(null);
        setMessage(rejectionMessages[error.message] ?? '送出未完成，請重新查核後再試。');
      } else if (data && !error) {
        setPending(null);
        await onRecorded();
      } else {
        setMessage('結果未確認，可重試原核對資料。');
      }
    } catch {
      setMessage('結果未確認，可重試原核對資料。');
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  return <form aria-label="登錄運費核對" onSubmit={event => void submit(event)}>
    <fieldset disabled={disabled || busy || Boolean(pending)}>
      <label>核實運費實收<input name="received" type="number" min="0" max="999999999999.99" step="0.01" required /></label>
      <label>核實運費退款<input name="refunded" type="number" min="0" max="999999999999.99" step="0.01" required /></label>
      <label>運費核對依據<textarea name="evidence" maxLength={2000} required /></label>
    </fieldset>
    <button type="submit" disabled={disabled || busy}>{pending ? '重試原運費核對' : '確認運費核對'}</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
