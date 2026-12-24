export interface ShippingExportRow {
  order_id: string;
  title: string;
  quantity: number;
  method: string;
  recipient_name: string | null;
  recipient_phone: string | null;
  address: string | null;
  store_chain: string | null;
  store_code: string | null;
  store_name: string | null;
}

export function groupBuyShippingCSV(rows: readonly ShippingExportRow[]): string;
