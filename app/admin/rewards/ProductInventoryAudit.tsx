'use client';

import { useRef } from 'react';
import ProductCatalogPreview, { type ProductCatalogPreviewHandle } from './ProductCatalogPreview';
import ProductIntake, { type ProductIntakeHandle } from './ProductIntake';

export default function ProductInventoryAudit() {
  const intake = useRef<ProductIntakeHandle>(null);
  const preview = useRef<ProductCatalogPreviewHandle>(null);

  return <>
    <ProductIntake ref={intake} onPreview={catalogId => preview.current?.showCatalog(catalogId)} />
    <ProductCatalogPreview ref={preview} onTrace={catalogId => intake.current?.traceCatalog(catalogId)} />
  </>;
}
