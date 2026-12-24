'use client';

import {useRef, useState} from 'react';
import {downloadCsv} from '../../../lib/download-csv';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Correction = {operation_id: string; previous_tracking: string; new_tracking: string; reason: string; created_at: string};

const correctionTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
});

const correctionDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
});

export default function ProductTrackingCorrection({orderId, tracking, initialTrackingSearch, editable, refresh}: {
  orderId: string;
  tracking: string;
  initialTrackingSearch: string;
  editable: boolean;
  refresh: () => Promise<void>;
}) {
  const [history, setHistory] = useState<Correction[] | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [trackingSearch, setTrackingSearch] = useState(initialTrackingSearch);
  const [operationSearch, setOperationSearch] = useState('');
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const readingHistory = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<{id: string; tracking: string; reason: string} | null>(null);

  async function load() {
    if (readingHistory.current) return;
    readingHistory.current = true;
    setLoadingHistory(true);
    setHistoryError(false);
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_product_tracking_corrections_v2', {p_order: orderId});
      if (error) throw error;
      setHistory(data ?? []);
    } catch {
      setHistoryError(true);
    } finally {
      readingHistory.current = false;
      setLoadingHistory(false);
    }
  }

  async function submit(newTracking: string, reason: string) {
    if (busy || !newTracking || newTracking === tracking || !reason) {
      if (!busy) setMessage('請填寫不同的物流單號及更正原因。');
      return;
    }
    if (request.current?.tracking !== newTracking || request.current.reason !== reason) {
      request.current = {id: crypto.randomUUID(), tracking: newTracking, reason};
    }
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_correct_product_tracking_v2', {
        p_order: orderId, p_operation: request.current.id, p_expected: tracking,
        p_tracking: newTracking, p_reason: reason,
      });
      if (error) {
        setMessage(error.message === 'product_tracking_changed'
          ? '物流單號已變更，請重新核對。' : '無法更正物流單號，請核對訂單狀態。');
        await refresh();
        return;
      }
      await refresh();
    } catch {
      setMessage('連線中斷，可重送相同的更正資料。');
    } finally {
      setBusy(false);
    }
  }

  const trackingNumber = trackingSearch.trim();
  const operationId = operationSearch.trim().toLowerCase();
  const filtered = !!(trackingNumber || operationId || from || through);
  const invalidDates = !!from && !!through && from > through;
  const visibleHistory = history?.filter(item => {
    if (invalidDates || (operationId && item.operation_id !== operationId)) return false;
    if (trackingNumber && item.previous_tracking !== trackingNumber
      && item.new_tracking !== trackingNumber) return false;
    if (!from && !through) return true;
    const day = correctionDay.format(new Date(item.created_at));
    return (!from || day >= from) && (!through || day <= through);
  }) ?? [];

  return (
    <details open={initialTrackingSearch ? true : undefined} onToggle={event => { if (event.currentTarget.open && history === null) void load(); }}>
      <summary>物流單號更正紀錄</summary>
      {editable && (
        <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          void submit(String(data.get('tracking') ?? '').trim(), String(data.get('reason') ?? '').trim());
        }}>
          <label>更正後物流單號 <input name="tracking" maxLength={180} required /></label>
          <label>更正原因 <textarea name="reason" maxLength={500} required /></label>
          <button type="submit" disabled={busy}>確認更正物流單號</button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
      {historyError && <p role="status">無法讀取物流單號更正紀錄。</p>}
      <button type="button" disabled={loadingHistory || busy} onClick={() => void load()}>重新讀取更正紀錄</button>
      {history?.length === 0 && <p>目前沒有更正紀錄。</p>}
      {!!history?.length && <>
        <label>搜尋更正前後的完整物流單號 <input type="search" value={trackingSearch}
          onChange={event => setTrackingSearch(event.target.value)} /></label>
        <label>完整更正操作編號 <input type="search" value={operationSearch}
          onChange={event => setOperationSearch(event.target.value)} /></label>
        <label>更正起日（台北時間） <input type="date" value={from}
          onChange={event => setFrom(event.target.value)} /></label>
        <label>更正迄日（台北時間） <input type="date" value={through}
          onChange={event => setThrough(event.target.value)} /></label>
        {filtered && <button type="button" onClick={() => {
          setTrackingSearch('');
          setOperationSearch('');
          setFrom('');
          setThrough('');
        }}>重設更正紀錄篩選</button>}
        {invalidDates ? <p role="status">更正迄日須等於或晚於起日。</p>
          : filtered && <p role="status">符合篩選 {visibleHistory.length} 筆，共 {history.length} 筆更正紀錄。</p>}
        <button type="button" disabled={loadingHistory || historyError || busy || !visibleHistory.length} onClick={() => downloadCsv([
          ['訂單編號','更正操作編號','原物流單號','更正後物流單號','更正原因','更正時間（台北時間）'],
          ...visibleHistory.map(item => [orderId, item.operation_id, item.previous_tracking, item.new_tracking,
            item.reason, correctionTime.format(new Date(item.created_at))]),
        ], `product-tracking-corrections-${orderId}${filtered ? '-filtered' : ''}.csv`)}>
          {filtered ? '下載篩選後物流單號更正 CSV' : '下載物流單號更正 CSV'}
        </button>
        {!!visibleHistory.length && <ul aria-label="物流單號更正紀錄列表">{visibleHistory.map(item => (
          <li key={item.operation_id}>
            <time dateTime={item.created_at}>{correctionTime.format(new Date(item.created_at))}</time>
            {' · '}{item.previous_tracking} → {item.new_tracking} · {item.reason}
            <div>更正操作編號 <code>{item.operation_id}</code></div>
          </li>
        ))}</ul>}
      </>}
    </details>
  );
}
