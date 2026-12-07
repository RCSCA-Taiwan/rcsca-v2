'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type DeliveryEvent = {id: string; state: string; note: string; created_at: string; acknowledged_at: string | null};

type ReturnBatch = {reservation_id: string; batch_id: string; title: string; batch: string | null;
  quantity: number; expires_on: string | null; restocked: boolean | null};

const labels: Record<string, string> = {
  delivered: '確認已送達',
  delivery_exception: '登錄配送異常',
  delivery_resumed: '確認恢復配送',
  return_received: '確認收到退件',
  return_restocked: '全件驗收合格，回補庫存並退點',
  return_refunded: '退回共享點，退件留待處置',
  return_partial: '部分退件結案',
  return_inspected: '回補勾選的商品明細並退回共享點',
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
  const [batches, setBatches] = useState<ReturnBatch[]>();
  const [action, setAction] = useState('return_refunded');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const actionId = useId();
  const inspecting = status === 'return_received';
  const exception = status === 'delivery_exception';
  const closed = status === 'return_restocked' || status === 'return_refunded' || status === 'return_inspected' || status === 'return_partial';
  const request = useRef<{id: string; state: string; note: string; selection: string} | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const client = getFulfillmentClient();
        const [history, inventory] = await Promise.all([
          client.rpc('admin_product_delivery_history_v2', {p_order: orderId}),
          inspecting || exception || closed ? client.rpc('admin_product_return_batches_v2', {p_order: orderId}) : null,
        ]);
        if (history.error || inventory?.error) throw history.error ?? inventory?.error;
        if (active) {
          setEvents(history.data ?? []);
          setBatches(inventory?.data ?? []);
        }
      } catch {
        if (active) setMessage('無法讀取配送紀錄，請重新整理。');
      }
    }
    void load();
    return () => { active = false; };
  }, [orderId, inspecting, exception, closed]);

  const lines = new Map<string, ReturnBatch[]>();
  for (const batch of batches ?? []) {
    const line = lines.get(batch.reservation_id) ?? [];
    line.push(batch);
    lines.set(batch.reservation_id, line);
  }

  async function acknowledge(eventId: string) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_acknowledge_product_delivery_issue_v2', {
        p_order: orderId, p_event: eventId,
      });
      if (error || !data) {
        setMessage('未能登錄受理，請重新整理並核對最新配送狀態。');
        return;
      }
      setEvents(previous => previous?.map(event => event.id === eventId
        ? {...event, acknowledged_at: data}
        : event));
      await refresh();
    } catch {
      setMessage('連線中斷，可重新確認受理。');
    } finally {
      setBusy(false);
    }
  }

  async function submit(state: string, note: string, selected: string[], returned: string[]) {
    if (busy || !note) return;
    if (state === 'delivered' && !window.confirm('確定已核對簽收或其他送達證明？')) return;
    if (state === 'return_received' && !window.confirm('確定協會已實際收到整筆訂單的退件？')) return;

    if (inspecting && !window.confirm(state === 'return_restocked'
      ? '確定整筆退件的商品數量、批次、效期及狀況均通過驗收？將回補庫存並按原效期退回共享點。'
      : state === 'return_inspected'
        ? `確定回補勾選的 ${selected.length} 項商品明細，其餘留待處置，並按原效期退回整筆共享點？`
        : '確定結案並按原效期退回共享點？這批退件將留待處置。')) return;

    if (state === 'return_partial') {
      if (returned.length === 0 || returned.length >= lines.size) {
        setMessage('請選擇已實際收到的部分商品明細。整筆退回請使用確認收到退件。');
        return;
      }
      if (!window.confirm('確定結案？本訂單結案後無法再登錄其他退件。只有已收到的商品明細會按原效期退點，合格明細會回補庫存。')) return;
    }

    const selection = JSON.stringify([selected.sort(), returned.sort()]);
    if (request.current?.state !== state || request.current.note !== note || request.current.selection !== selection) {
      request.current = {id: crypto.randomUUID(), state, note, selection};
    }
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const args = {
        p_order: orderId, p_operation: request.current.id, p_note: note,
        p_expected_event: events?.[0]?.id ?? null,
      };
      const {error} = state === 'return_partial'
        ? await client.rpc('admin_complete_partial_product_return_v2', {...args, p_returned: returned, p_restocked: selected})
        : state === 'return_inspected'
        ? await client.rpc('admin_complete_product_return_lines_v2', {...args, p_restocked: selected})
        : inspecting
          ? await client.rpc('admin_complete_product_return_v2', {...args, p_restock: state === 'return_restocked'})
          : await client.rpc('admin_record_product_delivery_event_v2', {...args, p_state: state});
      if (error) {
        setMessage(error.message === 'product_return_batch_ineligible'
          ? '原批次已過期或未通過庫存資格核對，請將該商品留待處置。'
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
            <li key={event.id}>{date.format(new Date(event.created_at))} · {labels[event.state]} · {event.note}
              {event.acknowledged_at && ` · 協會已受理 ${date.format(new Date(event.acknowledged_at))}`}
            </li>
          ))}
        </ul>
      )}
      {exception && events?.[0]?.state === 'delivery_exception' && !events[0].acknowledged_at && (
        <button type="button" disabled={busy} onClick={() => void acknowledge(events[0].id)}>確認受理配送異常</button>
      )}
      {message && <p role="status">{message}</p>}
      {closed && lines.size > 0 && (
        <ul aria-label="退件處置明細">
          {[...lines].map(([id, line]) => (
            <li key={id}>{line[0].title} · {line[0].restocked === null ? '未退回' : line[0].restocked ? '已回補' : '留待處置'} · {line.map(batch => batch.batch ?? '未標批次').join('、')}</li>
          ))}
        </ul>
      )}
      {events && !closed && (
        <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const state = String(data.get('state'));
          const returned = [...lines.keys()].filter(id => ['restock', 'hold'].includes(String(data.get(id))));
          const selected = state === 'return_partial'
            ? returned.filter(id => data.get(id) === 'restock')
            : data.getAll('restocked').map(String);
          void submit(state, String(data.get('note')).trim(), selected, returned);
        }}>
          <label htmlFor={actionId}>{inspecting ? '退件驗收結果' : '配送處理'}</label>
          <select id={actionId} name="state" onChange={event => setAction(event.currentTarget.value)}>
            {inspecting ? (
              <>
                <option value="return_refunded">{labels.return_refunded}</option>
                <option value="return_restocked">{labels.return_restocked}</option>
                {lines.size > 0 && <option value="return_inspected">{labels.return_inspected}</option>}
              </>
            ) : !exception ? (
              <>
                <option value="delivery_exception">{labels.delivery_exception}</option>
                {status === 'dispatched' && <option value="delivered">{labels.delivered}</option>}
              </>
            ) : (
              <>
                <option value="delivery_resumed">{labels.delivery_resumed}</option>
                <option value="delivered">{labels.delivered}</option>
                <option value="return_received">{labels.return_received}</option>
                {lines.size > 1 && <option value="return_partial">{labels.return_partial}</option>}
              </>
            )}
          </select>
          {inspecting && action === 'return_inspected' && (
            <fieldset>
              <legend>勾選整項合格的商品明細</legend>
              {[...lines].map(([id, line]) => (
                <div key={id}>
                  <label><input type="checkbox" name="restocked" value={id} /> {line[0].title}</label>
                  <ul>{line.map(batch => (
                    <li key={batch.batch_id}>{batch.batch ?? '未標批次'} · {batch.quantity} 件 · {batch.expires_on ?? '無標示效期'}</li>
                  ))}</ul>
                </div>
              ))}
            </fieldset>
          )}
          {exception && action === 'return_partial' && (
            <fieldset>
              <legend>部分退回商品明細</legend>
              {[...lines].map(([id, line]) => (
                <div key={id}>
                  <label htmlFor={id}>{line[0].title}</label>
                  <select id={id} name={id}>
                    <option value="none">未退回</option>
                    <option value="hold">已收回，留待處置</option>
                    <option value="restock">已收回，驗收合格並回補</option>
                  </select>
                  <ul>{line.map(batch => (
                    <li key={batch.batch_id}>{batch.batch ?? '未標批次'} · {batch.quantity} 件 · {batch.expires_on ?? '無標示效期'}</li>
                  ))}</ul>
                </div>
              ))}
            </fieldset>
          )}
          <label>處理紀錄 <textarea name="note" required maxLength={500} /></label>
          <button type="submit" disabled={busy}>{inspecting ? '完成退件驗收' : '儲存配送紀錄'}</button>
        </form>
      )}
    </section>
  );
}
