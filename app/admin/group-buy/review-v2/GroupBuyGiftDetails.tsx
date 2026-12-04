'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Gift = {contribution_id: string; title: string; item_number: number | null; reference_value_twd: number | null;
  delivery_terms: string | null; photo_path: string | null};

export default function GroupBuyGiftDetails({proposalId}: {proposalId: string}) {
  const [items, setItems] = useState<Gift[] | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function load() {
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const {data, error} = await client.rpc('group_buy_gift_submission_details_v2', {p_proposal: proposalId});
      if (error) throw error;
      const gifts = data ?? [];
      const paths = gifts.flatMap(gift => gift.photo_path ? [gift.photo_path] : []);
      const links: Record<string, string> = {};
      if (paths.length > 0) {
        const signed = await client.storage.from('group-buy-application-photos').createSignedUrls(paths, 300);
        if (signed.error) throw signed.error;
        signed.data.forEach((image, index) => {
          if (image.signedUrl) links[paths[index]] = image.signedUrl;
        });
      }
      setItems(gifts);
      setUrls(links);
    } catch {
      setMessage('無法讀取共享品資料，請重新查詢。');
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <button type="button" disabled={busy} onClick={() => void load()}>查看逐件共享品資料</button>
    {message && <p role="status">{message}</p>}
    {items?.map(gift => {
      const photo = gift.photo_path && urls[gift.photo_path];
      return <div key={gift.contribution_id}>
        <h3>{gift.item_number ? `第 ${gift.item_number} 件 · ` : ''}{gift.title}</h3>
        <p>{gift.reference_value_twd === null ? '未提供參考價值' : `參考價值 NT$ ${gift.reference_value_twd}`}</p>
        <p>{gift.delivery_terms || '未提供交付方式'}</p>
        {photo ? <img src={photo} alt={`${gift.title}的實體照片`} width={160} style={{maxWidth: '100%', height: 'auto'}} />
          : <p>{gift.photo_path ? '照片暫時無法預覽' : '未提供實體照片'}</p>}
      </div>;
    })}
  </section>;
}
