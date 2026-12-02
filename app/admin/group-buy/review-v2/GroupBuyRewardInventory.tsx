'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Gift = {contribution_id: string; title: string; description: string | null;
  reward_id: string | null; points: number | null; batch: string | null; expires_on: string | null};

export default function GroupBuyRewardInventory({proposalId}: {proposalId: string}) {
  const [gifts, setGifts] = useState<Gift[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(gift?: Gift, fields?: FormData) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      if (gift && fields) {
        const {error} = await client.rpc('admin_stage_group_buy_reward_v2', {
          p_contribution: gift.contribution_id, p_points: Number(fields.get('points')),
          p_batch: String(fields.get('batch') ?? ''), p_expires: String(fields.get('expires') ?? '') || null,
        });
        setMessage(error ? '入庫未確認，請核對點數、批次及效期。' : '已建立積分品入庫草稿。');
      }
      const {data, error} = await client.rpc('admin_group_buy_reward_inventory_v2', {p_proposal: proposalId});
      if (error) throw error;
      setGifts(data ?? []);
    } catch {
      setMessage('無法查詢入庫草稿，請重新查詢。');
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <h3>共享品積分入庫</h3>
    <button type="button" disabled={busy} onClick={() => void run()}>查詢已驗收共享品</button>
    {message && <p role="status">{message}</p>}
    {gifts?.length === 0 && <p>目前沒有可入庫的共享品。</p>}
    {gifts?.map(gift => <div key={gift.contribution_id}>
      <p>{gift.title} · {gift.reward_id ? '已建立草稿' : '待入庫'}</p>
      {gift.reward_id ? <p>{gift.points} 點 · 批次 {gift.batch}{gift.expires_on && ` · 效期 ${gift.expires_on}`}</p> : (
        <form onSubmit={event => {event.preventDefault(); void run(gift, new FormData(event.currentTarget));}}>
          <label>核定點數 <input name="points" type="number" min={1} max={2147483647} step={1} required /></label>
          <label>實體批次 <input name="batch" maxLength={80} required /></label>
          <label>效期（選填） <input name="expires" type="date" /></label>
          <button type="submit" disabled={busy}>建立入庫草稿</button>
        </form>
      )}
    </div>)}
  </section>;
}
