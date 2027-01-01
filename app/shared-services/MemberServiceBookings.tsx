'use client';

import MemberServiceSlots from './MemberServiceSlots';
import {useEffect, useRef, useState} from 'react';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

type Booking = {issuance_id: string; request_id: string; requested_at: string; status: string; is_current: boolean; slot_id: string | null};
type Stay = {issuance_id: string; request_id: string | null; checkout_on: string | null};
type Voucher = {issuance_id: string; title: string; booking_enabled: boolean; status: string; valid_from: string | null; valid_until: string | null};
const labels: Record<string, string> = {pending: '待企業回覆', confirmed: '已確認', declined: '已婉拒', withdrawn: '已撤回', rescheduled: '已改期'};
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei'});

const day = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeZone: 'Asia/Taipei'});

export default function MemberServiceBookings({vouchers}: {vouchers: Voucher[]}) {
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [stays, setStays] = useState<Stay[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [readFailed, setReadFailed] = useState(false);
  const readVersion = useRef(0);
  const [request, setRequest] = useState<{p_issuance: string; p_request: string; localTime: string; checkout?: string} | null>(null);

  async function refresh() {
    const version = ++readVersion.current;
    try {
      const client = getFulfillmentClient();
      const [schedule, lodging] = await Promise.all([
        client.rpc('member_service_booking_schedule_v2'),
        client.rpc('member_service_stays_v2'),
      ]);
      if (version !== readVersion.current) return;
      if (schedule.error || lodging.error) throw schedule.error ?? lodging.error;
      setBookings(schedule.data ?? []);
      setStays(lodging.data ?? []);
      setReadFailed(false);
    } catch {
      if (version !== readVersion.current) return;
      setBookings(null);
      setStays([]);
      setReadFailed(true);
    }
  }

  const hasVouchers = vouchers.length > 0;
  useEffect(() => {
    if (hasVouchers) void refresh();
    return () => { readVersion.current += 1; };
  }, [vouchers, hasVouchers]);

  async function submit(id: string, localTime: string, checkout?: string) {
    if (busy) return;
    const payload = request ?? {p_issuance: id, p_request: crypto.randomUUID(), localTime, checkout};
    setRequest(payload);
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const args = {p_issuance: payload.p_issuance, p_request: payload.p_request};
      const {error} = payload.checkout
        ? await client.rpc('member_request_service_stay_v2', {...args, p_checkin: payload.localTime, p_checkout: payload.checkout})
        : await client.rpc('member_request_service_booking_v2', {...args, p_requested_at: payload.localTime + ':00+08:00'});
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
          : error.message === 'service_slot_unavailable'
            ? '場次已開始或服務券狀態已更新，請重新查看預約。'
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
    <section aria-labelledby="member-service-booking-heading">
      <h2 id="member-service-booking-heading">服務預約</h2>
      <button type="button" disabled={busy} onClick={() => void refresh()}>重新查詢預約</button>
      {message && <p role="status">{message}</p>}
      {readFailed && <p role="status">無法讀取預約紀錄，請重新查詢。</p>}
      {request && <button type="button" disabled={busy} onClick={() => void submit(request.p_issuance, '')}>重試原預約</button>}
      {bookings && vouchers.map(voucher => {
        const booking = bookings.find(item => item.issuance_id === voucher.issuance_id && item.is_current);
        const previous = bookings.filter(item => item.issuance_id === voucher.issuance_id && !item.is_current);
        const lodging = stays.filter(stay => stay.issuance_id === voucher.issuance_id);
        const format = (item: Booking) => {
          const checkout = lodging.find(stay => stay.request_id === item.request_id)?.checkout_on;
          return checkout ? `入住 ${day.format(new Date(item.requested_at))} · 退房 ${checkout}` : time.format(new Date(item.requested_at));
        };
        const available = voucher.booking_enabled;
        const upcomingSlotId = booking?.status === 'confirmed' && new Date(booking.requested_at).getTime() > Date.now()
          ? booking.slot_id : null;
        const isLodging = lodging.length > 0;
        if (!booking && !available) return null;
        return (
          <article key={voucher.issuance_id}>
            <h3>{voucher.title}</h3>
            {booking && <p>{format(booking)} · {voucher.status === 'cancelled' ? '服務券已取消' : labels[booking.status]}</p>}
            {available && booking && (booking.status === 'pending' || upcomingSlotId) && (
              <button type="button" disabled={busy || Boolean(request)} onClick={() => void withdraw(booking)}>撤回預約</button>
            )}
            {available && booking && upcomingSlotId && (
              <MemberServiceSlots key={booking.request_id} issuanceId={voucher.issuance_id} onBooked={refresh}
                existing={{slotId: upcomingSlotId, requestId: booking.request_id}} />
            )}
            {previous.length > 0 && (
              <details>
                <summary>先前提出的時段</summary>
                <ul>{previous.map(item => <li key={item.request_id}>{format(item)} · {labels[item.status]}</li>)}</ul>
              </details>
            )}
            {available && (!booking || booking.status === 'declined' || booking.status === 'withdrawn') && (
              <div>
              {lodging.length === 0 && <MemberServiceSlots issuanceId={voucher.issuance_id} onBooked={refresh} />}
              <form onSubmit={event => {
                event.preventDefault();
                const fields = new FormData(event.currentTarget);
                const value = fields.get('time');
                const checkout = fields.get('checkout');
                if (typeof value === 'string' && value) void submit(voucher.issuance_id, value, typeof checkout === 'string' ? checkout : undefined);
              }}>
                <label>{isLodging ? '入住日期' : '希望時段（台灣時間）'} <input name="time"
                  type={isLodging ? 'date' : 'datetime-local'}
                  min={voucher.valid_from ? voucher.valid_from + (isLodging ? '' : 'T00:00') : undefined}
                  max={voucher.valid_until ? voucher.valid_until + (isLodging ? '' : 'T23:59') : undefined}
                  required disabled={busy || Boolean(request)} /></label>
                {isLodging && <label>退房日期 <input name="checkout" type="date" required disabled={busy || Boolean(request)} /></label>}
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
