/** テスト用。Code.gsが使う範囲だけのGoogleの代役。 */
export class FakeSheet {
  failNextWrite = false
  rows: unknown[][]
  constructor(rows: unknown[][] = [['見出し']]) { this.rows = rows }
  getLastRow() { return this.rows.length }
  getRange(row: number, col: number, height = 1, width = 1) {
    return {
      getValues: () => Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => this.rows[row - 1 + r]?.[col - 1 + c] ?? '')),
      setValues: (values: unknown[][]) => {
        if (this.failNextWrite) {
          this.failNextWrite = false
          throw new Error('書き込み失敗')
        }
        values.forEach((line, r) => line.forEach((v, c) => { (this.rows[row - 1 + r] ??= [])[col - 1 + c] = v }))
      },
    }
  }
}

export interface FakeFile { id: string; name: string; type: string; base64: string }
export interface Reply { ok: boolean; error?: string; detail?: string; data?: any }

export function fakeGas(code: string, members: { name: string; role: string }[]) {
  const sheets: Record<string, FakeSheet> = { 会計: new FakeSheet(), 明細: new FakeSheet(), イベント: new FakeSheet(), 頒布物: new FakeSheet() }
  const files: FakeFile[] = []
  const properties = new Map<string, string>()
  const state = { locked: false, log: '' }
  let ids = 0
  const file = (f: FakeFile) => ({
    getId: () => f.id, getName: () => f.name, getMimeType: () => f.type, getSize: () => f.base64.length,
    getLastUpdated: () => new Date(0), getBlob: () => ({ getBytes: () => f.base64 }),
  })
  const env = {
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n: string) => sheets[n] ?? null }), flush() {} },
    DriveApp: { getFolderById: () => ({ getFiles: () => { let i = 0; return { hasNext: () => i < files.length, next: () => file(files[i++]!) } } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => (state.locked = true), hasLock: () => state.locked, releaseLock: () => { state.locked = false } }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k: string) => properties.get(k) ?? null,
      setProperty: (k: string, v: string) => { properties.set(k, v) },
      deleteProperty: (k: string) => { properties.delete(k) },
    }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
    Utilities: {
      formatDate: (d: Date, _zone: string, format: string) => (format === 'yyyy-MM-dd' ? d.toISOString().slice(0, 10) : d.toISOString()),
      getUuid: () => `id${ids++}-${Math.random().toString(16).slice(2)}`,
      base64Encode: (bytes: string) => bytes,
    },
    console: { log: (text: string) => { state.log = text } },
    SHEET_URL: 'https://docs.google.com/spreadsheets/d/SHEET/edit',
    COVER_FOLDER_URL: 'https://drive.google.com/drive/folders/COVER',
    WEB_APP_URL: 'https://script.google.com/macros/s/TEST/exec',
    MEMBERS: members,
  }
  const load = new Function(...Object.keys(env), `${code}\nreturn { doPost, updateMembers }`)
  const api = load(...Object.values(env)) as { doPost: (e: unknown) => string; updateMembers: () => void }
  api.updateMembers()
  return {
    sheets, files, state, members, updateMembers: api.updateMembers,
    keyOf: (name: string): string => JSON.parse(properties.get('MEMBERS')!)[name]?.key,
    raw: (body: string): string => api.doPost({ postData: { contents: body } }),
    post(name: string, action: string, body: object = {}): Reply {
      return JSON.parse(this.raw(JSON.stringify({ key: this.keyOf(name), action, ...body })))
    },
  }
}
