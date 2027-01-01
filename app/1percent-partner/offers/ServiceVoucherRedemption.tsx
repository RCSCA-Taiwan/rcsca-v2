'use client';

import {useEffect, useState} from 'react';
import type {FormEvent} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

const receiptTime = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Taipei',
});

export default function ServiceVoucherRedemption() {
  const [allowed, setAllowed] = useState(false);
  const [serial, setSerial] = useState('');
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{assignment_id: string; redeemed_at: string} | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    async function checkPermission() {
      try {
        const {data, error} = await getFulfillmentClient().rpc('partner_service_redemption_preview_v2');
        if (active && !error) setAllowed(data === true);
      } catch {
        if (active) setAllowed(false);
      }
    }
    void checkPermission();
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || serial.trim().length !== 36) return;
    setBusy(true);
    setMessage('');
    setReceipt(null);
    try {
      const {data, error} = await getFulfillmentClient().rpc('partner_redeem_service_receipt_v2', {p_serial: serial.trim()});
      const result = data?.[0];
      if (result && !error) {
        setReceipt(result);
        setSerial('');
        setMessage('核銷已確認。');
      } else {
        setMessage('無法確認核銷，請核對券號後再試。');
      }
    } catch {
      setMessage('連線中斷，可用同一券號重試。');
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) return null;
  return (
    <section className="portalCard" aria-labelledby="partner-service-redemption-heading">
      <h2 id="partner-service-redemption-heading">服務券核銷驗收</h2>
      <form onSubmit={event => void submit(event)}>
        <label>券號 <input autoComplete="off" spellCheck={false} required maxLength={36}
          value={serial} disabled={busy} onChange={event => setSerial(event.currentTarget.value)} /></label>
        <button type="submit" disabled={busy || serial.trim().length !== 36}>{busy ? '核銷中' : '確認核銷'}</button>
      </form>
      {message && <p role="status">{message}</p>}
      {receipt && (
        <dl style={{overflowWrap: 'anywhere'}}>
          <dt>核銷紀錄編號</dt><dd>{receipt.assignment_id}</dd>
          <dt>核銷時間（台灣時間）</dt>
          <dd><time dateTime={receipt.redeemed_at}>{receiptTime.format(new Date(receipt.redeemed_at))}</time></dd>
        </dl>
      )}
    </section>
  );
}
