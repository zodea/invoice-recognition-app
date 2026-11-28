import { fileHash } from './file-utils.ts';
import { invokeTauri } from './platform.ts';

export function isSystemFile(name: string) {
  return /^(?:~\$|\.DS_Store$|Thumbs\.db$)/i.test(name || '');
}

export function intakeFile(file: File, relativePath = file.webkitRelativePath || file.name) {
  const parts = String(relativePath).replaceAll('\\', '/').split('/').filter(Boolean);
  return { file, name: file.name, relativePath: parts.join('/'), parentFolder: parts.slice(0, -1).join('/'), ext: file.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() || '' };
}

export async function identifyIntakeFile(file: File) {
  const data = intakeFile(file);
  const sha256 = await fileHash(file);
  return { ...data, sha256, sha256Short: sha256.slice(0, 8) };
}

export function supplementFolder(parentFolder: string) {
  return /(?:^|\/)[^/]*(?:行程单|附件|明细)[^/]*(?:\/|$)/.test(parentFolder);
}

export function paymentEvidenceFolder(file: File) {
  return intakeFile(file).parentFolder.split('/').some(part => /^(?:垫资)?(?:付款|支付)(?:凭证|截图)(?:$|[（(\s])/.test(part));
}

export async function pickDesktopIntakeFolder(onRead?: (done: number, count: number) => void) {
  const selection = await invokeTauri<{ id: string, skipped: number, files: { path: string, name: string }[] } | null>('pick_intake_folder');
  if (!selection) return null;
  const files = [];
  let skipped = selection.skipped;
  try {
    onRead?.(0, selection.files.length);
    for (const [index, entry] of selection.files.entries()) {
      try {
        const bytes = await invokeTauri<number[]>('read_intake_file', { selection: selection.id, index });
        const file = new File([new Uint8Array(bytes)], entry.name);
        Object.defineProperty(file, 'webkitRelativePath', { value: entry.path });
        files.push(file);
      } catch {
        skipped++;
      }
      onRead?.(index + 1, selection.files.length);
    }
  } finally {
    await invokeTauri('release_intake_folder', { selection: selection.id });
  }
  return { files, skipped };
}
