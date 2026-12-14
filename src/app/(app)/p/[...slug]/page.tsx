import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { db } from '@/server/db';
import { getGrants, requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { pageAccess, sanitizeConfig } from '@/platform/pages';
import { PageView } from '@/platform/render';
import { Notice, PageHeader } from '@/components/ui';

/** A page created in the Page Builder. Access is decided here for every request. */
export default async function DynamicPage({ params, searchParams }: { params: Promise<{ slug: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const [{ slug }, sp, { t, locale }] = await Promise.all([params, searchParams, getI18n()]);
  const path = slug.join('/');
  const page = await db.page.findUnique({ where: { slug: path }, include: { module: true } });
  if (!page) notFound();
  // the draft is visible only to administrators, through the builder's Preview link
  const preview = sp.preview === '1' && user.role === 'ADMIN';
  if (!preview) {
    if (page.status !== 'PUBLISHED' || (page.module && !page.module.active)) notFound();
    if (!pageAccess(page, page.module?.code ?? null, user, await getGrants())) redirect('/?denied=1');
  }
  const config = sanitizeConfig(preview ? page.draftConfig : page.config);
  return (
    <>
      <PageHeader title={locale === 'az' ? page.titleAz : page.titleEn} subtitle={page.module ? (locale === 'az' ? page.module.nameAz : page.module.nameEn) : undefined}>
        {preview && <Link href={`/admin/pages/${page.id}`} className="btn">← {t('Back to the builder')}</Link>}
      </PageHeader>
      {preview && <Notice>{t('Preview of the draft. Users see the published version until you publish.')}</Notice>}
      <PageView config={config} searchParams={sp} basePath={`/p/${path}`} />
    </>
  );
}
