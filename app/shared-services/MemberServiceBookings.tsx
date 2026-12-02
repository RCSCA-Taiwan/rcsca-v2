'use client';

import {useEffect, useState} from 'react';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

type Booking = {issuance_id: string; requested_at: string; status: string};
type Voucher = {issuance_id: string; title: string; serial_number: string | null; status: string};
const labels: Record<string, string> = {pending: '待企業回覆', confirmed: '已確認', declined: '已婉拒'};
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei'});

export default function MemberServiceBookings({vouchers}: {vouchers: Voucher[]}) {
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [request, setRequest] = useState<{p_issuance: string; p_request: string; p_requested_at: string} | null>(null);

  async function refresh() {
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_service_bookings_v2');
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

  if (!hasVouchers) return null;
  return (
    <section>
      <h2>服務預約</h2>
      <button type="button" disabled={busy} onClick={() => void refresh()}>重新查詢預約</button>
      {message && <p role="status">{message}</p>}
      {request && <button type="button" disabled={busy} onClick={() => void submit(request.p_issuance, '')}>重試原預約</button>}
      {bookings && vouchers.map(voucher => {
        const booking = bookings.find(item => item.issuance_id === voucher.issuance_id);
        const available = Boolean(voucher.serial_number);
        if (!booking && !available) return null;
        return (
          <article key={voucher.issuance_id}>
            <h3>{voucher.title}</h3>
            {booking && <p>{time.format(new Date(booking.requested_at))} · {voucher.status === 'cancelled' ? '服務券已取消' : labels[booking.status]}</p>}
            {available && (!booking || booking.status === 'declined') && (
              <form onSubmit={event => {
                event.preventDefault();
                const value = new FormData(event.currentTarget).get('time');
                if (typeof value === 'string' && value) void submit(voucher.issuance_id, value);
              }}>
                <label>希望時段（台灣時間） <input name="time" type="datetime-local" required disabled={busy || Boolean(request)} /></label>
                <button type="submit" disabled={busy || Boolean(request)}>提出預約</button>
              </form>
            )}
          </article>
        );
      })}
    </section>
  );
}
