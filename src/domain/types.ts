export type ProductKind = 'single' | 'sharedSet' | 'independentSet'

export interface Component {
  productId: string
  qty: number
}

export interface Product {
  id: string
  name: string
  kind: ProductKind
  /** 単品では空。 */
  components: Component[]
  /** 縮小済みの表紙画像（data URL）。 */
  image?: string
  /** Driveから読んだ表紙の版（ファイルID:更新日時）。 */
  coverKey?: string
  hidden: boolean
  createdAt: string
}

export interface EventInfo {
  id: string
  name: string
  /** YYYY-MM-DD */
  date: string
  showStock: boolean
  hidden: boolean
}

export interface EventItem {
  eventId: string
  productId: string
  price: number
  /** 共有セットでは使わない（常に0）。 */
  broughtIn: number
  /** falseなら構成品として搬入するだけで、単品では売らない。 */
  sellable: boolean
}

export interface SaleLine {
  productId: string
  name: string
  kind: ProductKind
  unitPrice: number
  qty: number
  /** 1点あたりの構成。会計時点の写し。 */
  components: { productId: string; name: string; qty: number }[]
}

export interface Sale {
  id: string
  eventId: string
  /** ISO 8601（UTC） */
  at: string
  total: number
  received: number
  change: number
  canceledAt?: string
  /** 共有中に会計した人の名前。 */
  by?: string
  lines: SaleLine[]
}

/** 商品ID → 数量 */
export type CartQty = Record<string, number>

export interface Cart {
  saleId: string
  eventId: string
  qty: CartQty
}

export interface SaleContext {
  eventId: string
  products: Product[]
  items: EventItem[]
  sales: Sale[]
}
