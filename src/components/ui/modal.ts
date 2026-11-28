import { Dialog } from '@vuetify/v0'
import Content from './UiModalContent.vue'

/** Shared modal parts for business forms with their own headers and footers. */
export const UiModal = {
  Root: Dialog.Root, Activator: Dialog.Activator, Close: Dialog.Close,
  Content, Title: Dialog.Title, Description: Dialog.Description,
} as const
