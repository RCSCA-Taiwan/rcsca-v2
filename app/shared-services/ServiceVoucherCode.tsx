'use client';

import {useState} from 'react';

export default function ServiceVoucherCode({serial}: {serial: string}) {
  const [message, setMessage] = useState('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(serial);
      setMessage('已複製券號。');
    } catch {
      setMessage('無法自動複製，請手動選取券號。');
    }
  }

  return (
    <div>
      <p>核銷券號 <code style={{overflowWrap: 'anywhere', userSelect: 'text'}}>{serial}</code></p>
      <button type="button" onClick={() => void copy()}>複製券號</button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
