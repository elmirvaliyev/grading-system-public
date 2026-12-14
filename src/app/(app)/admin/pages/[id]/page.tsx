import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { sanitizeConfig } from '@/platform/pages';
import { ActionButton, ConfirmButton, EditDialog, Field } from '@/components/action-form';
import { DeleteButton } from '@/components/manage';
import { PageBuilder, type BuilderEntity } from '@/components/page-builder';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';
import { deletePageAction, savePageAction, setPageStatusAction } from '@/app/actions/platform';

export default async function PageEditor({ params }: { params: Promise<{ id: string }> }) {
  await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const page = await db.page.findUnique({ where: { id: Number((await params).id) || 0 }, include: { module: true } });
  if (!page) notFound();
  const [modules, entityRows, roles, users] = await Promise.all([
    db.module.findMany({ orderBy: { sortOrder: 'asc' } }),
    db.entity.findMany({ where: { active: true }, include: { fields: { where: { active: true }, orderBy: { sortOrder: 'asc' } } }, orderBy: { code: 'asc' } }),
    db.role.findMany({ where: { active: true } }),
    db.user.findMany({ where: { active: true, platformOwner: false }, orderBy: { name: 'asc' } }),
  ]);
  const entities: BuilderEntity[] = entityRows.map((e) => ({ code: e.code, name: locale === 'az' ? e.nameAz : e.nameEn, hasWorkflow: e.workflowId !== null, fields: e.fields.map((f) => ({ code: f.code, label: locale === 'az' ? f.labelAz : f.labelEn })) }));
  const dirty = page.config !== page.draftConfig;
  const accessRoles = JSON.parse(page.accessRoles) as string[], accessUsers = (JSON.parse(page.accessUsers) as number[]).map(Number);
  const hidden = { id: page.id };
  const tone = page.status === 'PUBLISHED' ? 'green' : page.status === 'DRAFT' ? 'amber' : 'slate';

  return (
    <>
      <PageHeader title={locale === 'az' ? page.titleAz : page.titleEn} subtitle={<span className="flex items-center gap-2"><Badge tone={tone}>{t(page.status === 'PUBLISHED' ? 'Published' : page.status === 'DRAFT' ? 'Draft' : 'Archived')}</Badge><span className="font-mono">/p/{page.slug}</span>· {fmtDateTime(page.updatedAt)} · {page.updatedBy}</span>}>
        <Link href="/admin/pages" className="btn">← {t('Page Builder')}</Link>
        <Link href={`/p/${page.slug}?preview=1`} className="btn" data-preview>{t('Preview')}</Link>
        {page.status !== 'PUBLISHED' || dirty
          ? <ConfirmButton action={setPageStatusAction} hidden={{ ...hidden, status: 'PUBLISHED' }} className="btn btn-primary" danger={false} confirmLabel={t('Publish')} message={t('Publish the current draft? Users with access will see it immediately.')}>{t('Publish')}</ConfirmButton>
          : null}
        {page.status === 'PUBLISHED' && <ActionButton action={setPageStatusAction} hidden={{ ...hidden, status: 'DRAFT' }} className="btn">{t('Unpublish')}</ActionButton>}
        {page.status !== 'ARCHIVED' && <ConfirmButton action={setPageStatusAction} hidden={{ ...hidden, status: 'ARCHIVED' }} className="btn" danger={false} confirmLabel={t('Archive')} message={t('Archive this page? It disappears from the menu and can no longer be opened.')}>{t('Archive')}</ConfirmButton>}
      </PageHeader>
      {page.status === 'PUBLISHED' && dirty && <Notice>{t('This page has unpublished changes: users still see the last published version. Use Preview to check the draft, then Publish.')}</Notice>}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div>
          <h2 className="mb-2 text-sm font-semibold text-slate-800">{t('Layout (draft)')}</h2>
          <PageBuilder pageId={page.id} initial={sanitizeConfig(page.draftConfig)} entities={entities} />
        </div>
        <div className="space-y-4">
          <Card title={t('Page settings')} action={
            <EditDialog action={savePageAction} hidden={hidden} title={t('Page settings')} label={t('Edit')} wide>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('Title (AZ)')}><input name="titleAz" defaultValue={page.titleAz} required className="input" /></Field>
                <Field label={t('Title (EN)')}><input name="titleEn" defaultValue={page.titleEn} required className="input" /></Field>
                <Field label={t('Route')}><input name="slug" defaultValue={page.slug} required className="input font-mono" /></Field>
                <Field label={t('Module')}><select name="moduleId" defaultValue={page.moduleId ?? ''} className="input"><option value="">{t('(none)')}</option>{modules.map((m) => <option key={m.id} value={m.id}>{locale === 'az' ? m.nameAz : m.nameEn}</option>)}</select></Field>
              </div>
              <Field label={t('Who can access this page?')}>
                <select name="accessMode" defaultValue={page.accessMode} className="input">
                  <option value="PERMISSION">{t('By permission (Access Management: View on the page or its module)')}</option>
                  <option value="AUTH">{t('Everyone signed in')}</option>
                  <option value="ROLES">{t('Selected roles')}</option>
                  <option value="USERS">{t('Selected users')}</option>
                </select>
              </Field>
              <fieldset><legend className="label">{t('Selected roles')}</legend>
                <div className="flex flex-wrap gap-3 text-sm">{roles.map((r) => <label key={r.code} className="flex items-center gap-1.5"><input type="checkbox" name="accessRoles" value={r.code} defaultChecked={accessRoles.includes(r.code)} /> {locale === 'az' ? r.nameAz : r.nameEn}</label>)}</div>
              </fieldset>
              <fieldset><legend className="label">{t('Selected users')}</legend>
                <div className="flex max-h-32 flex-wrap gap-3 overflow-y-auto text-sm">{users.map((u) => <label key={u.id} className="flex items-center gap-1.5"><input type="checkbox" name="accessUsers" value={u.id} defaultChecked={accessUsers.includes(u.id)} /> {u.name}</label>)}</div>
              </fieldset>
              <p className="text-xs text-slate-500">{t('What a user may do with the data on the page (create, edit, delete, export, approve) is set per entity in Access Management.')}</p>
            </EditDialog>}>
            <dl className="space-y-1.5 text-sm">
              <div><dt className="text-xs text-slate-500">{t('Module')}</dt><dd>{page.module ? (locale === 'az' ? page.module.nameAz : page.module.nameEn) : '—'}</dd></div>
              <div><dt className="text-xs text-slate-500">{t('Who can access this page?')}</dt><dd>{t(page.accessMode === 'AUTH' ? 'Everyone signed in' : page.accessMode === 'ROLES' ? 'Selected roles' : page.accessMode === 'USERS' ? 'Selected users' : 'By permission')}{page.accessMode === 'ROLES' && `: ${accessRoles.join(', ')}`}</dd></div>
              <div><dt className="text-xs text-slate-500">{t('Published')}</dt><dd>{page.publishedAt ? fmtDateTime(page.publishedAt) : '—'}</dd></div>
            </dl>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link href={`/admin/access?resource=page:${page.slug}`} className="btn btn-sm">{t('Permissions')}</Link>
              {!page.publishedAt && <DeleteButton action={deletePageAction} hidden={hidden} what={page.slug} />}
            </div>
            {page.publishedAt && <p className="mt-2 text-xs text-slate-500">{t('A page that has been published cannot be deleted; archive it instead.')}</p>}
          </Card>
        </div>
      </div>
    </>
  );
}
