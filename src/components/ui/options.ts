export type OptionValue = string | number
export interface UiOption<T extends OptionValue = OptionValue> {
  value: T
  label: string
  disabled?: boolean
}
export interface UiTreeNode extends UiOption<string> {
  children?: readonly UiTreeNode[]
}
export type TagTone = 'neutral' | 'brand' | 'ok' | 'warn' | 'danger' | 'blue' | 'green' | 'amber' | 'red'
