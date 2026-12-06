import type { ArchiveAlias, DirectoryKind } from './expense-types.ts';

type ArchiveNames = Partial<Record<DirectoryKind, readonly string[]>> & { aliases?: readonly ArchiveAlias[] };

export function normalizeEntityName(value: unknown): string {
  return String(value ?? '').trim().normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

export function normalizeCompanyEntity(value: unknown): string {
  const name = String(value ?? '').trim().normalize('NFKC').replace(/[(（]\s*\d+\s*[)）]$/u, '');
  return normalizeEntityName(name);
}

export function resolveArchiveAlias(kind: DirectoryKind, value: string, dir: ArchiveNames): string {
  const key = normalizeEntityName(value);
  if (!key) return value;
  const names = dir[kind] ?? [];
  const canonical = names.find(name => normalizeEntityName(name) === key);
  if (canonical !== undefined) return canonical;
  const alias = dir.aliases?.find(item => item.kind === kind && normalizeEntityName(item.name) === key);
  return alias && names.includes(alias.target) ? alias.target : value;
}
