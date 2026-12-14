// Configurable pages. A page is a layout (rows → columns → components) saved as JSON. Only the
// component types below exist; every property is checked and anything else is dropped, so a page
// definition can never carry HTML, script or an external link.

import type { Page } from '@prisma/client';
import { decide, pageRes, type GrantSet } from './permissions';

export const WIDTHS = ['full', '1/2', '1/3', '2/3', '1/4'] as const;
export type Width = (typeof WIDTHS)[number];

type PropKind = 'text' | 'textarea' | 'entity' | 'field' | 'fields' | 'select' | 'bool' | 'number' | 'href';
export interface PropDef { key: string; label: string; kind: PropKind; options?: string[] }
const L = (base: string, label: string): PropDef[] => [{ key: `${base}Az`, label: `${label} (AZ)`, kind: 'text' }, { key: `${base}En`, label: `${label} (EN)`, kind: 'text' }];
const AGG: PropDef = { key: 'agg', label: 'Calculation', kind: 'select', options: ['count', 'sum', 'avg', 'min', 'max'] };

/** The component library of the page builder and the properties each component accepts. */
export const COMPONENTS: Record<string, { label: string; props: PropDef[]; container?: boolean }> = {
  heading: { label: 'Heading', props: [...L('text', 'Text'), { key: 'level', label: 'Size', kind: 'select', options: ['1', '2', '3'] }] },
  text: { label: 'Text', props: [{ key: 'textAz', label: 'Text (AZ)', kind: 'textarea' }, { key: 'textEn', label: 'Text (EN)', kind: 'textarea' }] },
  info: { label: 'Information card', props: [...L('title', 'Title'), { key: 'textAz', label: 'Text (AZ)', kind: 'textarea' }, { key: 'textEn', label: 'Text (EN)', kind: 'textarea' }, { key: 'tone', label: 'Tone', kind: 'select', options: ['blue', 'amber', 'green'] }] },
  kpi: { label: 'KPI card', props: [...L('label', 'Label'), { key: 'entity', label: 'Entity', kind: 'entity' }, AGG, { key: 'field', label: 'Field', kind: 'field' }] },
  progress: { label: 'Progress indicator', props: [...L('label', 'Label'), { key: 'entity', label: 'Entity', kind: 'entity' }, AGG, { key: 'field', label: 'Field', kind: 'field' }, { key: 'max', label: 'Target (100%)', kind: 'number' }] },
  chart: { label: 'Chart', props: [...L('title', 'Title'), { key: 'entity', label: 'Entity', kind: 'entity' }, { key: 'groupBy', label: 'Group by', kind: 'field' }, AGG, { key: 'field', label: 'Field', kind: 'field' }] },
  datagrid: { label: 'Data grid', props: [...L('title', 'Title'), { key: 'entity', label: 'Entity', kind: 'entity' }, { key: 'columns', label: 'Columns (empty = all)', kind: 'fields' }, { key: 'search', label: 'Search box', kind: 'bool' }, { key: 'filters', label: 'Filters', kind: 'fields' }, { key: 'readOnly', label: 'Read-only table', kind: 'bool' }] },
  form: { label: 'Form', props: [...L('title', 'Title'), { key: 'entity', label: 'Entity', kind: 'entity' }] },
  button: { label: 'Button', props: [...L('label', 'Label'), { key: 'href', label: 'Opens (internal route, e.g. /p/performance/goals)', kind: 'href' }, { key: 'primary', label: 'Primary style', kind: 'bool' }] },
  tabs: { label: 'Tabs', props: [], container: true },
  accordion: { label: 'Accordion', props: [], container: true },
};

export interface PageComponent { type: string; items?: { titleAz: string; titleEn: string; components: PageComponent[] }[]; [prop: string]: unknown }
export interface PageColumn { width: Width; card: boolean; titleAz: string; titleEn: string; components: PageComponent[] }
export interface PageConfig { rows: { columns: PageColumn[] }[] }

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
const CODE = /^[a-z][a-z0-9_]{0,39}$/;
/** Only routes inside this application; no scheme, no host, no script. */
export const isInternalRoute = (v: unknown): v is string => typeof v === 'string' && /^\/(?!\/)[\w\-./?=&%]*$/.test(v) && !v.includes('..');

function cleanComponent(raw: unknown, depth: number): PageComponent | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const def = COMPONENTS[String(src.type)];
  if (!def) return null;
  const out: PageComponent = { type: String(src.type) };
  for (const p of def.props) {
    const v = src[p.key];
    if (p.kind === 'bool') out[p.key] = v === true || v === 'true' || v === 'on';
    else if (p.kind === 'number') out[p.key] = Number.isFinite(Number(v)) ? Number(v) : 0;
    else if (p.kind === 'entity') out[p.key] = CODE.test(String(v)) ? String(v) : '';
    else if (p.kind === 'field') out[p.key] = v === '@status' || CODE.test(String(v)) ? String(v) : '';
    else if (p.kind === 'fields') out[p.key] = (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter((x) => x === '@status' || CODE.test(x)).slice(0, 30);
    else if (p.kind === 'select') out[p.key] = p.options!.includes(String(v)) ? String(v) : p.options![0];
    else if (p.kind === 'href') out[p.key] = isInternalRoute(v) ? v : '';
    else out[p.key] = str(v);
  }
  if (def.container) {
    out.items = depth >= 2 ? [] : (Array.isArray(src.items) ? src.items : []).slice(0, 12).map((it) => {
      const i = (it ?? {}) as Record<string, unknown>;
      return { titleAz: str(i.titleAz, 200), titleEn: str(i.titleEn, 200), components: (Array.isArray(i.components) ? i.components : []).slice(0, 20).map((c) => cleanComponent(c, depth + 1)).filter((c): c is PageComponent => !!c) };
    });
  }
  return out;
}

/** Normalises anything into a valid page configuration (unknown components and properties are removed). */
export function sanitizeConfig(raw: unknown): PageConfig {
  let src = raw;
  if (typeof raw === 'string') { try { src = JSON.parse(raw); } catch { src = {}; } }
  const rows = Array.isArray((src as { rows?: unknown })?.rows) ? (src as { rows: unknown[] }).rows : [];
  return {
    rows: rows.slice(0, 40).map((r) => ({
      columns: (Array.isArray((r as { columns?: unknown })?.columns) ? (r as { columns: unknown[] }).columns : []).slice(0, 4).map((c) => {
        const col = (c ?? {}) as Record<string, unknown>;
        return {
          width: (WIDTHS as readonly string[]).includes(String(col.width)) ? (col.width as Width) : 'full',
          card: col.card === true || col.card === 'true',
          titleAz: str(col.titleAz, 200), titleEn: str(col.titleEn, 200),
          components: (Array.isArray(col.components) ? col.components : []).slice(0, 20).map((x) => cleanComponent(x, 0)).filter((x): x is PageComponent => !!x),
        };
      }),
    })),
  };
}

export const SLUG = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*){0,3}$/;
export const ACCESS_MODES = ['PERMISSION', 'AUTH', 'ROLES', 'USERS'] as const;

/** Who may open a page: decided on the server for every request, never by hiding a link. */
export function pageAccess(page: Pick<Page, 'slug' | 'accessMode' | 'accessRoles' | 'accessUsers'>, moduleCode: string | null, user: { id: number; role: string; roleCode: string }, grants: GrantSet): boolean {
  if (user.role === 'ADMIN') return true;
  if (page.accessMode === 'AUTH') return true;
  if (page.accessMode === 'ROLES') return (JSON.parse(page.accessRoles) as string[]).includes(user.roleCode);
  if (page.accessMode === 'USERS') return (JSON.parse(page.accessUsers) as number[]).map(Number).includes(user.id);
  return decide(grants, false, pageRes(page.slug), 'VIEW', moduleCode);
}
