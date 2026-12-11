'use client';

import {useEffect, useRef, useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Row = {reward_id: string; title: string; slot_id: string | null; starts_at: string | null; capacity: number | null; booked: number};
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei'});

export default function PartnerServiceSlots() {
  const [ready, setReady] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<{p_slot: string; p_reward: string; p_start: string; p_capacity: number} | null>(null);
  const capacityRequest = useRef<{p_slot: string; p_operation: string; p_expected: number; p_capacity: number} | null>(null);
  const rewards = new Map(rows?.map(row => [row.reward_id, row.title]));

  useEffect(() => { setReady(true); }, []);

  async function run(fields?: FormData) {
    if (busy) return;
    const request = pending ?? (fields && {
      p_slot: crypto.randomUUID(),
      p_reward: String(fields.get('reward')),
      p_start: String(fields.get('starts')) + ':00+08:00',
      p_capacity: Number(fields.get('capacity')),
    });
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      if (request) {
        setPending(request);
        const {error} = await client.rpc('partner_create_service_slot_v2', request);
        if (error && error.code !== 'P0001') throw error;
        setPending(null);
        setMessage(error ? '場次未新增，請確認時段、名額及企業權限。' : '已新增場次。');
      }
      const {data, error} = await client.rpc('partner_service_slot_workload_v2');
      if (error) throw error;
      setRows(data ?? []);
    } catch {
      setMessage(request ? '無法確認新增結果，請重試原場次或重新查詢。' : '無法讀取固定場次。');
    } finally {
      setBusy(false);
    }
  }

  async function updateCapacity(row: Row, capacity: number) {
    if (busy || pending || !row.slot_id || row.capacity === null) return;
    if (!Number.isInteger(capacity) || capacity === row.capacity) {
      setMessage('請輸入不同的名額。');
      return;
    }
    const previous = capacityRequest.current;
    const request = previous?.p_slot === row.slot_id && previous.p_expected === row.capacity && previous.p_capacity === capacity
      ? previous
      : {p_slot: row.slot_id, p_operation: crypto.randomUUID(), p_expected: row.capacity, p_capacity: capacity};
    capacityRequest.current = request;
    const client = getFulfillmentClient();
    setBusy(true);
    setMessage('');
    try {
      const {error} = await client.rpc('partner_update_service_slot_capacity_v2', request);
      if (error && error.code !== 'P0001') throw error;
      capacityRequest.current = null;
      const result = await client.rpc('partner_service_slot_workload_v2');
      if (!result.error) setRows(result.data ?? []);
      setMessage(error?.message === 'service_slot_capacity_below_bookings'
        ? '新名額不可少於已預約人數。'
        : error ? '名額未更新，請核對目前場次資料。'
          : result.error ? '名額已更新，請重新查詢場次。' : '場次名額已更新。');
    } catch {
      setMessage('連線中斷，可重送同一筆名額修改。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="portalCard" aria-label="固定場次驗收">
      <h2>固定場次驗收</h2>
      <button type="button" disabled={!ready || busy} onClick={() => void run()}>{pending ? '重試新增場次' : '查詢可管理服務'}</button>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>目前沒有可管理的服務。</p>}
      {rewards.size > 0 && (
        <form onSubmit={event => {event.preventDefault(); void run(new FormData(event.currentTarget));}}>
          <fieldset disabled={busy || Boolean(pending)}>
            <label>服務 <select name="reward" required>{[...rewards].map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select></label>
            <label>開始時間（台灣時間） <input name="starts" type="datetime-local" required /></label>
            <label>名額 <input name="capacity" type="number" min={1} max={2147483647} step={1} required /></label>
            <button type="submit">新增場次</button>
          </fieldset>
        </form>
      )}
      <ul>{rows?.map(row => row.slot_id && row.starts_at && (
        <li key={row.slot_id}>
          <p>{row.title} · {time.format(new Date(row.starts_at))} · 已預約 {row.booked} / {row.capacity} 名</p>
          <form key={row.capacity} onSubmit={event => {
            event.preventDefault();
            void updateCapacity(row, Number(new FormData(event.currentTarget).get('newCapacity')));
          }}>
            <fieldset disabled={busy || Boolean(pending)}>
              <label>調整名額 <input name="newCapacity" type="number" defaultValue={row.capacity ?? 1}
                min={Math.max(1, row.booked)} max={2147483647} step={1} required /></label>
              <button type="submit">更新場次名額</button>
            </fieldset>
          </form>
        </li>
      ))}</ul>
    </section>
  );
}
