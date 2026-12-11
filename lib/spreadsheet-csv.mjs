export function csvCell(value, {preserveText = false} = {}) {
  const text = String(value ?? '');
  const safe = text && (preserveText || /^(?:\s*[=+\-@]|[\t\r\n])/u.test(text)) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}
