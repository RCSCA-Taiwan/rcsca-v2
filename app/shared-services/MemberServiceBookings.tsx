'use client';

import MemberServiceSlots from './MemberServiceSlots';
import {useEffect, useState} from 'react';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

type Booking = {issuance_id: string; request_id: string; requested_at: string; status: string; is_current: boolean; slot_id: string | null};
type Voucher = {issuance_id: string; title: string; serial_number: string | null; status: string};
const labels: Record<string, string> = {pending: '待企業回覆', confirmed: '已確認', declined: '已婉拒', withdrawn: '已撤回', rescheduled: '已改期'};
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei'});

export default function MemberServiceBookings({vouchers}: {vouchers: Voucher[]}) {
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [request, setRequest] = useState<{p_issuance: string; p_request: string; p_requested_at: string} | null>(null);

  async function refresh() {
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_service_booking_schedule_v2');
      if (error) throw error;
      setBookings(data ?? []);
    } catch {
      setMessage('無法讀取預約紀錄，請重新查詢。');
    }
  }

  const hasVouchers = vouchers.length > 0;
  useEffect(() => { if (hasVouchers) void refresh(); }, [hasVouchers]);

  async function submit(id: string, localTime: string) {
    if (busy) return;
    const payload = request ?? {p_issuance: id, p_request: crypto.randomUUID(), p_requested_at: localTime + ':00+08:00'};
    setRequest(payload);
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('member_request_service_booking_v2', payload);
      if (error) {
        if (error.code === 'P0001') {
          setRequest(null);
          setMessage(error.message === 'invalid_booking_time' ? '請選擇服務券效期內的未來時段。' : '未能提出預約，請核對服務券與既有預約。');
          await refresh();
        } else {
          setMessage('送出結果未確認，可重試原預約。');
        }
      } else {
        setRequest(null);
        setMessage('已提出預約，請等候企業回覆。');
        await refresh();
      }
    } catch {
      setMessage('送出結果未確認，可重試原預約。');
    } finally {
      setBusy(false);
    }
  }

  async function withdraw(booking: Booking) {
    if (busy || request || !window.confirm('確定撤回這個預約時段？服務券仍保留。')) return;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('member_withdraw_service_booking_v2', {
        p_issuance: booking.issuance_id, p_request: booking.request_id,
      });
      if (error) {
        setMessage(error.message === 'service_booking_not_pending'
          ? '企業已回覆這筆預約，請重新查看結果。'
          : '無法確認撤回結果，請重新查看預約。');
      } else {
        setMessage('已撤回預約，可以提出新時段。');
      }
      await refresh();
    } catch {
      setMessage('連線中斷，請重新查詢預約。');
    } finally {
      setBusy(false);
    }
  }

  if (!hasVouchers) return null;
  return (
    <section>
      <h2>服務預約</h2>
      <button type="button" disabled={busy} onClick={() => void refresh()}>重新查詢預約</button>
      {message && <p role="status">{message}</p>}
      {request && <button type="button" disabled={busy} onClick={() => void submit(request.p_issuance, '')}>重試原預約</button>}
      {bookings && vouchers.map(voucher => {
        const booking = bookings.find(item => item.issuance_id === voucher.issuance_id && item.is_current);
        const previous = bookings.filter(item => item.issuance_id === voucher.issuance_id && !item.is_current);
        const available = Boolean(voucher.serial_number);
        if (!booking && !available) return null;
        return (
          <article key={voucher.issuance_id}>
            <h3>{voucher.title}</h3>
            {booking && <p>{time.format(new Date(booking.requested_at))} · {voucher.status === 'cancelled' ? '服務券已取消' : labels[booking.status]}</p>}
            {available && booking?.status === 'pending' && (
              <button type="button" disabled={busy || Boolean(request)} onClick={() => void withdraw(booking)}>撤回預約</button>
            )}
            {available && booking?.status === 'confirmed' && booking.slot_id && new Date(booking.requested_at).getTime() > Date.now() && (
              <MemberServiceSlots key={booking.request_id} issuanceId={voucher.issuance_id} onBooked={refresh}
                existing={{slotId: booking.slot_id, requestId: booking.request_id}} />
            )}
            {previous.length > 0 && (
              <details>
                <summary>先前提出的時段</summary>
                <ul>{previous.map(item => <li key={item.request_id}>{time.format(new Date(item.requested_at))} · {labels[item.status]}</li>)}</ul>
              </details>
            )}
            {available && (!booking || booking.status === 'declined' || booking.status === 'withdrawn') && (
              <div>
              <MemberServiceSlots issuanceId={voucher.issuance_id} onBooked={refresh} />
              <form onSubmit={event => {
                event.preventDefault();
                const value = new FormData(event.currentTarget).get('time');
                if (typeof value === 'string' && value) void submit(voucher.issuance_id, value);
              }}>
                <label>希望時段（台灣時間） <input name="time" type="datetime-local" required disabled={busy || Boolean(request)} /></label>
                <button type="submit" disabled={busy || Boolean(request)}>提出預約</button>
              </form>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
