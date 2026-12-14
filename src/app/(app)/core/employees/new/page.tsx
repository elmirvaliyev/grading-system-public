import Link from 'next/link';
import { redirect } from 'next/navigation';
import { allowed, requireAccess } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { Card, PageHeader } from '@/components/ui';
import { saveEmployeeAction } from '@/app/actions/core';
import { EmployeeFields } from '../fields';

export default async function NewEmployeePage() {
  const { user, scope } = await requireAccess();
  if (scope || !(await allowed(moduleRes('core'), 'CREATE'))) redirect('/core/employees');
  const { t, locale } = await getI18n();
  return (
    <>
      <PageHeader title={t('New employee')} subtitle={t('After saving, place the employee on a position in the Assignments section.')}>
        <Link href="/core/employees" className="btn">← {t('Employees')}</Link>
      </PageHeader>
      <Card>
        <ActionForm action={saveEmployeeAction}>
          <EmployeeFields companyId={user.companyId ?? 1} e={null} t={t} locale={locale} />
          <div className="mt-4"><SubmitButton>{t('Save')}</SubmitButton></div>
        </ActionForm>
      </Card>
    </>
  );
}
