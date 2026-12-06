'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type DeliveryEvent = {id: string; state: string; note: string; created_at: string};

const labels: Record<string, string> = {
  delivery_exception: '登錄配送異常',
  delivery_resumed: '確認恢復配送',
  return_received: '確認收到退件',
  return_restocked: '全件驗收合格，回補庫存並退點',
  return_refunded: '退回共享點，退件留待處置',
};
const date = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei',
});

export default function ProductDeliveryEvents({orderId, status, refresh}: {
  orderId: string;
  status: string;
  refresh: () => Promise<void>;
}) {
  const [events, setEvents] = useState<DeliveryEvent[]>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const actionId = useId();
  const inspecting = status === 'return_received';
  const closed = status === 'return_restocked' || status === 'return_refunded';
  const request = useRef<{id: string; state: string; note: string} | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const {data, error} = await getFulfillmentClient().rpc('admin_product_delivery_events_v2', {p_order: orderId});
        if (error) throw error;
        if (active) setEvents(data ?? []);
      } catch {
        if (active) setMessage('無法讀取配送紀錄，請重新整理。');
      }
    }
    void load();
    return () => { active = false; };
  }, [orderId]);

  async function submit(state: string, note: string) {
    if (busy || !note) return;
    if (state === 'return_received' && !window.confirm('確定協會已實際收到整筆訂單的退件？')) return;

    if (inspecting && !window.confirm(state === 'return_restocked'
      ? '確定整筆退件的商品數量、批次、效期及狀況均通過驗收？將回補庫存並按原效期退回共享點。'
      : '確定結案並按原效期退回共享點？這批退件將留待處置。')) return;

    if (request.current?.state !== state || request.current.note !== note) {
      request.current = {id: crypto.randomUUID(), state, note};
    }
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const args = {
        p_order: orderId, p_operation: request.current.id, p_note: note,
        p_expected_event: events?.[0]?.id ?? null,
      };
      const {error} = inspecting
        ? await client.rpc('admin_complete_product_return_v2', {...args, p_restock: state === 'return_restocked'})
        : await client.rpc('admin_record_product_delivery_event_v2', {...args, p_state: state});
      if (error) {
        setMessage(error.message === 'product_return_batch_ineligible'
          ? '原批次已過期或未通過庫存資格核對，請選擇退點並保留退件待處置。'
          : '無法儲存處理結果，請核對最新紀錄後再試。');
      }
      await refresh();
    } catch {
      setMessage('連線中斷，可重送相同處理內容。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="配送異常處理">
      {events && events.length > 0 && (
        <ul>
          {events.map(event => (
            <li key={event.id}>{date.format(new Date(event.created_at))} · {labels[event.state]} · {event.note}</li>
          ))}
        </ul>
      )}
      {message && <p role="status">{message}</p>}
      {events && !closed && (
        <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          void submit(String(data.get('state')), String(data.get('note')).trim());
        }}>
          <label htmlFor={actionId}>{inspecting ? '退件驗收結果' : '配送處理'}</label>
          <select id={actionId} name="state">
            {inspecting ? (
              <>
                <option value="return_refunded">{labels.return_refunded}</option>
                <option value="return_restocked">{labels.return_restocked}</option>
              </>
            ) : status === 'dispatched' ? (
              <option value="delivery_exception">{labels.delivery_exception}</option>
            ) : (
              <>
                <option value="delivery_resumed">{labels.delivery_resumed}</option>
                <option value="return_received">{labels.return_received}</option>
              </>
            )}
          </select>
          <label>處理紀錄 <textarea name="note" required maxLength={500} /></label>
          <button type="submit" disabled={busy}>{inspecting ? '完成退件驗收' : '儲存配送紀錄'}</button>
        </form>
      )}
    </section>
  );
}
