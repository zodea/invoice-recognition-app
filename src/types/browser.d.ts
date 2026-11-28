import 'vue'

declare global {
  interface Window {
    __inv?: typeof import('../invoiceStore')
    __del?: typeof import('../store')
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>
  }
  interface FileSystemDirectoryHandle {
    values(): AsyncIterableIterator<FileSystemDirectoryHandle | FileSystemFileHandle>
    entries(): AsyncIterableIterator<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>
  }
}
declare module 'vue' {
  interface InputHTMLAttributes { webkitdirectory?: boolean | string }
  interface HTMLAttributes { [attribute: `data-${string}`]: string | number | boolean | undefined }
}
