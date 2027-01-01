'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {downloadCsv} from '../../../lib/download-csv';
import ProductReturnInstallments from './ProductReturnInstallments';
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
  return_installment: '已登錄分次退件',
  return_complete: '退件全部結案',
  return_inspected: '回補勾選的商品明細並退回共享點',
};
const eventLabel = (state: string) => labels[state] ?? state;

const date = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei',
});

const localDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
});

export default function ProductDeliveryEvents({orderId, status, refresh}: {
  orderId: string;
  status: string;
  refresh: () => Promise<void>;
}) {
  const [eventState, setEventState] = useState('');
  const [eventLookup, setEventLookup] = useState('');
  const [acknowledgement, setAcknowledgement] = useState('');
  const [eventFrom, setEventFrom] = useState('');
  const [eventThrough, setEventThrough] = useState('');
  const [events, setEvents] = useState<DeliveryEvent[]>();
  const [batches, setBatches] = useState<ReturnBatch[]>();
  const [action, setAction] = useState('return_refunded');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const actionId = useId();
  const inspecting = status === 'return_received';
  const exception = status === 'delivery_exception';
  const closed = status === 'return_restocked' || status === 'return_refunded' || status === 'return_inspected' || status === 'return_partial';
  const installment = status === 'return_installment' || status === 'return_complete';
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
  }, [orderId, status, inspecting, exception, closed, revision]);

  const invalidDates = !!eventFrom && !!eventThrough && eventFrom > eventThrough;
  const eventId = eventLookup.trim().toLowerCase();
  const filtered = !!(eventId || eventState || eventFrom || eventThrough || acknowledgement);
  const visibleEvents = events?.filter(event => {
    if (invalidDates || (eventId && event.id !== eventId) || (eventState && event.state !== eventState)) return false;
    if (acknowledgement && (event.state !== 'delivery_exception'
      || !!event.acknowledged_at !== (acknowledgement === 'acknowledged'))) return false;
    if (!eventFrom && !eventThrough) return true;
    const day = localDay.format(new Date(event.created_at));
    return (!eventFrom || day >= eventFrom) && (!eventThrough || day <= eventThrough);
  }) ?? [];
  const eventStates = [...new Set(events?.map(event => event.state))];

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

  async function submit(state: string, note: string, selected: string[]) {
    if (busy || !note) return;
    if (state === 'delivered' && !window.confirm('確定已核對簽收或其他送達證明？')) return;
    if (state === 'return_received' && !window.confirm('確定協會已實際收到整筆訂單的退件？')) return;

    if (inspecting && !window.confirm(state === 'return_restocked'
      ? '確定整筆退件的商品數量、批次、效期及狀況均通過驗收？將回補庫存並按原效期退回共享點。'
      : state === 'return_inspected'
        ? `確定回補勾選的 ${selected.length} 項商品明細，其餘留待處置，並按原效期退回整筆共享點？`
        : '確定結案並按原效期退回共享點？這批退件將留待處置。')) return;

    const selection = JSON.stringify(selected.sort());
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
      const {error} = state === 'return_inspected'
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
        <>
          <label>完整配送事件編號 <input type="search" value={eventLookup}
            onChange={event => setEventLookup(event.target.value)} /></label>
          <label>配送與退件紀錄狀態 <select value={eventState} onChange={event => setEventState(event.target.value)}>
            <option value="">全部紀錄</option>
            {eventStates.map(state => <option key={state} value={state}>{eventLabel(state)}</option>)}
          </select></label>
          <label>配送異常受理狀態 <select value={acknowledgement}
            onChange={event => setAcknowledgement(event.target.value)}>
            <option value="">全部紀錄</option>
            <option value="acknowledged">異常已受理</option>
            <option value="pending">異常無受理紀錄</option>
          </select></label>
          <label>紀錄起日（台北時間） <input type="date" value={eventFrom}
            onChange={event => setEventFrom(event.target.value)} /></label>
          <label>紀錄迄日（台北時間） <input type="date" value={eventThrough}
            onChange={event => setEventThrough(event.target.value)} /></label>
          {filtered && <button type="button" onClick={() => {
            setEventLookup('');
            setAcknowledgement('');
            setEventState('');
            setEventFrom('');
            setEventThrough('');
          }}>重設配送紀錄篩選</button>}
          {invalidDates ? <p role="status">紀錄迄日須等於或晚於起日。</p>
            : filtered && <p role="status">符合篩選 {visibleEvents.length} 筆，共 {events.length} 筆紀錄。</p>}
          <button type="button" disabled={busy || !visibleEvents.length} onClick={() => downloadCsv([
            ['訂單編號','事件編號','配送狀態','紀錄時間（台北時間）','受理時間（台北時間）','處理紀錄'],
            ...visibleEvents.map(event => [
              orderId, event.id, eventLabel(event.state), date.format(new Date(event.created_at)),
              event.acknowledged_at ? date.format(new Date(event.acknowledged_at)) : '', event.note,
            ]),
          ], `product-delivery-history-${orderId}${eventId && visibleEvents.length ? `-${visibleEvents[0].id}` : ''}${eventState ? `-${eventState}` : ''}${acknowledgement ? `-${acknowledgement}` : ''}${eventFrom || eventThrough ? `-${eventFrom || 'start'}_${eventThrough || 'end'}` : ''}.csv`)}>
            {filtered ? '下載篩選後配送與退件紀錄 CSV' : '下載配送與退件紀錄 CSV'}
          </button>
          <ul aria-label="管理端配送與退件紀錄">
            {visibleEvents.map(event => (
              <li key={event.id}><time dateTime={event.created_at}>{date.format(new Date(event.created_at))}</time> · {eventLabel(event.state)} · {event.note}
                {event.acknowledged_at && ` · 協會已受理 ${date.format(new Date(event.acknowledged_at))}`}
                {event.state === 'delivery_exception' && !event.acknowledged_at && ' · 尚無受理紀錄'}
                <div>事件編號 <code>{event.id}</code></div>
              </li>
            ))}
          </ul>
        </>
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
      {events?.[0] && events[0].state === status && (inspecting || exception || closed || installment) && (
        <ProductReturnInstallments
          key={events[0].id} orderId={orderId} eventId={events[0].id}
          closed={status === 'return_complete' || (closed && status !== 'return_partial')}
          onSaved={async () => { setEvents(undefined); setRevision(value => value + 1); await refresh(); }}
        />
      )}
      {events && !closed && !installment && (
        <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const state = String(data.get('state'));
          void submit(state, String(data.get('note')).trim(), data.getAll('restocked').map(String));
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
          <label>處理紀錄 <textarea name="note" required maxLength={500} /></label>
          <button type="submit" disabled={busy}>{inspecting ? '完成退件驗收' : '儲存配送紀錄'}</button>
        </form>
      )}
    </section>
  );
}
