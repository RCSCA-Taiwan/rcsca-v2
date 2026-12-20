'use client';

import { useRef } from 'react';
import ProductCatalogPreview from './ProductCatalogPreview';
import ProductIntake, { type ProductIntakeHandle } from './ProductIntake';

export default function ProductInventoryAudit() {
  const intake = useRef<ProductIntakeHandle>(null);

  return <>
    <ProductIntake ref={intake} />
    <ProductCatalogPreview onTrace={catalogId => intake.current?.traceCatalog(catalogId)} />
  </>;
}
