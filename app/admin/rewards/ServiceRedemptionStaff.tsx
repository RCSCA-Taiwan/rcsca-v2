'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Staff = {
  enterprise_id: string;
  enterprise_name: string;
  user_id: string | null;
  member_name: string | null;
  role: string | null;
  eligible: boolean;
  authorized: boolean;
};

export default function ServiceRedemptionStaff() {
  const [taxId, setTaxId] = useState('');
  const [searchedTaxId, setSearchedTaxId] = useState('');
  const [rows, setRows] = useState<Staff[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function load(id: string) {
    const {data, error} = await getFulfillmentClient().rpc('admin_service_redemption_staff_v2', {p_tax_id: id});
    if (error) throw error;
    setRows(data ?? []);
    setSearchedTaxId(id);
  }

  async function search() {
    setBusy(true);
    setRows(null);
    setMessage('');
    try {
      await load(taxId.trim());
    } catch {
      setMessage('無法查詢企業成員，請確認管理員權限後重試。');
    } finally {
      setBusy(false);
    }
  }

  async function update(row: Staff) {
    if (busy || !row.user_id || (!row.authorized && !row.eligible)) return;
    const action = row.authorized ? '撤銷' : '授予';
    if (!window.confirm(`確定${action}此成員的服務券核銷與預約回覆權限？`)) return;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_set_service_redemption_staff_v2', {
        p_enterprise: row.enterprise_id, p_user: row.user_id, p_authorized: !row.authorized,
      });
      if (error) throw error;
      await load(searchedTaxId);
      setMessage(`已${action}權限。`);
    } catch {
      setRows(null);
      setMessage('無法確認授權結果，請重新查詢企業。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="portalCard">
      <h2>企業服務券人員授權</h2>
      <form onSubmit={event => { event.preventDefault(); if (!busy && taxId.trim()) void search(); }}>
        <label>企業統編 <input value={taxId} required inputMode="numeric" maxLength={16}
          disabled={busy} onChange={event => {setTaxId(event.currentTarget.value); setRows(null); setMessage('');}} /></label>
        <button type="submit" disabled={busy || !taxId.trim()}>{busy ? '處理中' : '查詢企業成員'}</button>
      </form>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>查無此企業統編。</p>}
      {rows && rows.length > 0 && <h3>{rows[0].enterprise_name}</h3>}
      {rows?.map(row => row.user_id ? (
        <article key={row.user_id}>
          <p>{row.member_name || row.user_id} · {row.role ?? '已離開企業'} · {row.authorized ? '已授權' : '未授權'}</p>
          {!row.eligible && <p>目前不符合授權資格。</p>}
          {(row.eligible || row.authorized) && <button type="button" disabled={busy} onClick={() => void update(row)}>
            {row.authorized ? '撤銷授權' : '授權'}
          </button>}
        </article>
      ) : <p key={row.enterprise_id}>此企業目前沒有成員。</p>)}
    </section>
  );
}
