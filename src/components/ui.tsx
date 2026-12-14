'use client';

import Link from 'next/link';
import { useI18n } from '@/i18n/client';

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

export function Card({ title, action, children, className = '', pad = true }: { title?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`card ${className}`}>
      {title && (
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          {action}
        </div>
      )}
      <div className={pad ? 'p-4' : 'overflow-x-auto'}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

const tones = {
  slate: 'bg-slate-100 text-slate-700 border-slate-200',
  green: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  red: 'bg-red-50 text-red-800 border-red-200',
  blue: 'bg-brand-50 text-brand-700 border-brand-100',
};
export function Badge({ tone = 'slate', children }: { tone?: keyof typeof tones; children: React.ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  return <Badge tone={status === 'ACTIVE' ? 'green' : status === 'DRAFT' ? 'amber' : 'slate'}>{status === 'ACTIVE' ? t('Active') : status === 'DRAFT' ? t('Draft') : t('Archived')}</Badge>;
}

export function GradeBadge({ grade, name }: { grade: number | null | undefined; name?: string }) {
  if (grade === null || grade === undefined) return <span className="text-slate-400">—</span>;
  return <span title={name} className="inline-flex h-6 min-w-[2rem] items-center justify-center rounded-md on-primary bg-brand-600 px-1.5 text-xs font-semibold tabular-nums">{grade}</span>;
}

export function Notice({ tone = 'amber', children }: { tone?: 'amber' | 'blue' | 'red'; children: React.ReactNode }) {
  const c = tone === 'amber' ? 'border-amber-200 bg-amber-50 text-amber-900' : tone === 'red' ? 'border-red-200 bg-red-50 text-red-900' : 'border-brand-100 bg-brand-50 text-brand-900';
  return <div className={`mb-4 rounded-md border px-4 py-3 text-sm ${c}`}>{children}</div>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-10 text-center text-sm text-slate-500">{children}</div>;
}

/** Lets result pages show another (historical) model version via ?v=<id>. */
export function VersionPicker({ versions, current, basePath }: { versions: { id: number; name: string; status: string }[]; current: number; basePath: string }) {
  const { t } = useI18n();
  const shown = versions.filter((v) => v.status !== 'DRAFT');
  if (shown.length < 2) return null;
  return (
    <div className="flex items-center gap-1 text-xs">
      <span className="text-slate-500">{t('Model version:')}</span>
      {shown.map((v) => (
        <Link key={v.id} href={`${basePath}?v=${v.id}`} className={`rounded-md border px-2 py-1 ${v.id === current ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
          {v.name}{v.status === 'ACTIVE' ? ` · ${t('active')}` : ''}
        </Link>
      ))}
    </div>
  );
}

export function Tabs({ tabs, current, basePath }: { tabs: [string, string][]; current: string; basePath: string }) {
  const { t } = useI18n();
  return (
    <div className="mb-4 flex flex-wrap gap-1 border-b border-slate-200">
      {tabs.map(([key, label]) => (
        <Link key={key} href={`${basePath}?tab=${key}`} className={`-mb-px border-b-2 px-3 py-2 text-sm ${key === current ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>
          {t(label)}
        </Link>
      ))}
    </div>
  );
}
