import { csvCell } from './spreadsheet-csv.mjs';

export function downloadCsv(rows: (string | number)[][], filename: string) {
  const csv = '\uFEFF' + rows.map(row => row.map(value => csvCell(value)).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url),1000);
}
