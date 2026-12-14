import { notFound, redirect } from 'next/navigation';
import { allowed, requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { loadEntity } from '@/platform/entities';
import { entityRes } from '@/platform/permissions';
import { EntityGrid } from '@/platform/render';
import { PageHeader } from '@/components/ui';

/** The generated screen of a configurable entity: list, search, add, edit, delete, status changes. */
export default async function EntityPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser();
  const [{ code }, sp, { locale }] = await Promise.all([params, searchParams, getI18n()]);
  const entity = await loadEntity(code);
  if (!entity || !entity.active) notFound();
  if (!(await allowed(entityRes(entity.code), 'VIEW', entity.module?.code))) redirect('/?denied=1');
  const filters = [...(entity.workflow ? ['@status'] : []), ...entity.fields.filter((f) => f.type === 'select').map((f) => f.code)].slice(0, 3);
  return (
    <>
      <PageHeader title={locale === 'az' ? entity.nameAz : entity.nameEn} />
      <EntityGrid code={entity.code} search filters={filters} searchParams={sp} basePath={`/e/${entity.code}`} />
    </>
  );
}
