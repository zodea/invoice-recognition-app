export interface TableColumn<T> {
  key: string
  label: string
  field?: Extract<keyof T, string>
  width: number
  fixed?: 'left' | 'right'
  align?: 'left' | 'right'
  grow?: boolean
}

export type RowId = string | number
