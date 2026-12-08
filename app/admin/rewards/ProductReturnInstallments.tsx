'use client';

import {useEffect, useRef, useState} from 'react';
import type {FormEvent} from 'react';
import {buildProductReturnItems} from '../../../lib/product-return-quantities';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Batch = {
  reservation_id: string;
  batch_source: string;
  batch_id: string;
  title: string;
  batch: string | null;
  quantity: number;
  returned: number;
  restocked: number;
  expires_on: string | null;
  eligible: boolean;
};

export default function ProductReturnInstallments({orderId, eventId, closed, onSaved}: {
  orderId: string;
  eventId: string;
  closed: boolean;
  onSaved: () => Promise<void>;
}) {
  const [batches, setBatches] = useState<Batch[]>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef<{id: string; payload: string} | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const {data, error} = await getFulfillmentClient().rpc('admin_product_return_quantities_v2', {p_order: orderId});
        if (error) throw error;
        if (active) setBatches(data ?? []);
      } catch {
        if (active) setMessage('無法讀取原出貨批次，請重新整理。');
      }
    }
    void load();
    return () => { active = false; };
  }, [orderId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !batches) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const note = String(values.get('return-note') ?? '').trim();
    let items;
    try {
      items = buildProductReturnItems(batches, values);
    } catch {
      setMessage('請核對本次收回件數、剩餘件數及可回補件數。');
      return;
    }
    if (!note || !items.length) {
      setMessage('請輸入本次實際收回件數及驗收紀錄。');
      return;
    }
    if (!window.confirm('確定已收到並驗收所填件數？本次會退回原效期共享點，並回補填列的合格件數。')) return;

    const payload = JSON.stringify({items, note});
    if (operation.current?.payload !== payload) operation.current = {id: crypto.randomUUID(), payload};
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_record_product_return_installment_v2', {
        p_order: orderId, p_operation: operation.current.id,
        p_expected_event: eventId, p_note: note, p_items: items,
      });
      if (error) {
        setMessage(error.message === 'product_return_batch_ineligible'
          ? '原批次已過期或未通過資格核對，該批退件可退點並留待處置。'
          : '無法儲存本次退件，請核對件數與最新配送紀錄。');
        return;
      }
      form.reset();
      setMessage('已登錄本次退件。');
      await onSaved();
    } catch {
      setMessage('連線中斷，可重送相同驗收內容。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form aria-label="分次退件驗收" onSubmit={event => void submit(event)}>
      <h4>{closed ? '原批次退件明細' : '按批次登錄本次退件'}</h4>
      {batches?.map((batch, index) => {
        const remaining = batch.quantity - batch.returned;
        return (
          <fieldset key={`${batch.reservation_id}-${batch.batch_source}-${batch.batch_id}`}>
            <legend>{batch.title} · {batch.batch ?? '未標批次'}</legend>
            <p>原出貨 {batch.quantity} 件 · 已退回 {batch.returned} 件 · 剩餘可退 {remaining} 件 · 已回補 {batch.restocked} 件</p>
            {batch.expires_on && <p>效期 {batch.expires_on}</p>}
            {!closed && remaining > 0 && (
              <>
                <label>本次收回件數 <input type="number" name={`returned-${index}`} min={0} max={remaining} step={1} defaultValue={0} /></label>
                <label>其中合格回補件數 <input type="number" name={`restocked-${index}`} min={0} max={remaining} step={1} defaultValue={0} disabled={!batch.eligible} /></label>
                {!batch.eligible && <p>原批次目前不可回補，退件將留待處置。</p>}
              </>
            )}
          </fieldset>
        );
      })}
      {!closed && !!batches?.some(batch => batch.returned < batch.quantity) && (
        <>
          <label>本次驗收紀錄 <textarea name="return-note" required maxLength={500} /></label>
          <button disabled={busy} type="submit">{busy ? '登錄中' : '登錄本次退件'}</button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </form>
  );
}
