'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

type Slot = {slot_id: string; starts_at: string; remaining: number};
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei'});

export default function MemberServiceSlots({issuanceId, onBooked}: {issuanceId: string; onBooked: () => Promise<void>}) {
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [pending, setPending] = useState<{p_slot: string; p_request: string} | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function load() {
    const {data, error} = await getFulfillmentClient().rpc('member_service_slots_v2', {p_issuance: issuanceId});
    if (error) throw error;
    setSlots(data ?? []);
  }

  async function run(slot?: Slot) {
    if (busy) return;
    if (slot && !pending && !window.confirm(`確定預約 ${time.format(new Date(slot.starts_at))} 的場次？`)) return;
    const request = pending ?? (slot && {p_slot: slot.slot_id, p_request: crypto.randomUUID()});
    setBusy(true);
    setMessage('');
    try {
      if (request) {
        setPending(request);
        const {error} = await getFulfillmentClient().rpc('member_book_service_slot_v2', {
          ...request, p_issuance: issuanceId,
        });
        if (!error) {
          setPending(null);
          setSlots(null);
          setMessage('場次已確認。');
          await onBooked();
          return;
        }
        if (error.code !== 'P0001') throw error;
        setPending(null);
        setMessage(error.message === 'service_slot_full' ? '此場次已額滿。' : '無法預約此場次，請查看最新預約狀態。');
      }
      await load();
    } catch {
      setMessage(request ? '預約狀態未確認，請重試原場次。' : '無法讀取固定場次。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" disabled={busy} onClick={() => void run()}>{pending ? '重試原場次' : '查詢固定場次'}</button>
      {message && <p role="status">{message}</p>}
      {slots?.length === 0 && <p>目前沒有可選的固定場次。</p>}
      {slots?.map(slot => (
        <p key={slot.slot_id}>{time.format(new Date(slot.starts_at))} · 剩餘 {slot.remaining} 名
          <button type="button" disabled={busy || Boolean(pending) || slot.remaining < 1} onClick={() => void run(slot)}>選擇場次</button>
        </p>
      ))}
    </div>
  );
}
