/** 全角数字と桁区切りも受け付ける。0以上の整数でなければnull。 */
export function parseCount(text: string): number | null {
  const normalized = text.normalize('NFKC').replaceAll(',', '').trim()
  return /^\d{1,7}$/.test(normalized) ? Number(normalized) : null
}
