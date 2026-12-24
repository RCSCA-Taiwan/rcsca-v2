'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

export default function GroupBuyApplicationPhotos({proposalId}: {proposalId: string}) {
  const [urls, setUrls] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function load() {
    setBusy(true);
    setMessage('');
    setUrls(null);
    try {
      const client = getFulfillmentClient();
      const {data, error} = await client.rpc('group_buy_application_photo_paths_v2', {p_proposal: proposalId});
      if (error) throw error;
      if (!data?.length) {
        setUrls([]);
        return;
      }
      const signed = await client.storage.from('group-buy-application-photos').createSignedUrls(data, 300);
      if (signed.error) throw signed.error;
      setUrls(signed.data.map(photo => {
        if (!photo.signedUrl) throw Error('photo_preview_unavailable');
        return photo.signedUrl;
      }));
    } catch {
      setMessage('無法預覽照片，請重新讀取。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" disabled={busy} onClick={() => void load()}>{busy ? '讀取中' : '查看商品照片'}</button>
      {message && <p role="status">{message}</p>}
      {urls?.length === 0 && <p>此申請沒有商品照片。</p>}
      {urls?.map((url, index) => <img key={url} src={url} alt={`商品照片 ${index + 1}`}
        width={160} style={{maxWidth: '100%', height: 'auto'}} />)}
    </div>
  );
}
