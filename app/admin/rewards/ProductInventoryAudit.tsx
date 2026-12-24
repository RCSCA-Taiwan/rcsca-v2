'use client';

import { useRef } from 'react';
import ProductCatalogPreview, { type ProductCatalogPreviewHandle } from './ProductCatalogPreview';
import ProductRedemptions, { type ProductRedemptionsHandle } from './ProductRedemptions';
import ProductIntake, { type ProductIntakeHandle } from './ProductIntake';

export default function ProductInventoryAudit() {
  const intake = useRef<ProductIntakeHandle>(null);
  const preview = useRef<ProductCatalogPreviewHandle>(null);
  const redemptions = useRef<ProductRedemptionsHandle>(null);

  return <>
    <ProductIntake ref={intake} onPreview={catalogId => preview.current?.showCatalog(catalogId)}
      onOrder={orderId => redemptions.current?.showOrder(orderId)} />
    <ProductCatalogPreview ref={preview} onTrace={catalogId => intake.current?.traceCatalog(catalogId)} />
    <ProductRedemptions ref={redemptions} onReceipt={(receiptId, orderId) => intake.current?.traceReceipt(receiptId, orderId)} />
  </>;
}
