// Initial platform configuration: the system modules, the menu, the default role permissions, and
// a SAMPLE Performance Management module made only of configuration (entities, fields, a workflow
// and pages) — the same things an administrator creates in the Admin Panel.
// Idempotent: each part is created only when it does not exist yet; nothing is ever overwritten.

import { db } from '@/server/db';
import { copyCoreRightsToLookups, copyGradingRightsToCore, LEVEL_DEFAULTS, seedRoleDefaults, type Action } from './permissions';
import { audit } from '@/server/audit';
import { ensureLicensing } from '@/server/licensing';
import { ensureCore } from '@/core/migrate';
import { ensureSystemScale } from '@/core/competencies';
import type { PageConfig } from './pages';

const MODULES = [
  { code: 'core', nameAz: 'Əsas HR məlumatları', nameEn: 'Core HR', icon: 'users', sortOrder: 0, system: true, description: 'Employees, assignments, organisational units, positions and reference lists shared by every module' },
  { code: 'grading', nameAz: 'Dərəcələndirmə', nameEn: 'Grading', icon: 'award', sortOrder: 1, system: true, description: 'Job evaluation, grades, salary structure and budget' },
  { code: 'performance', nameAz: 'Fəaliyyətin idarə edilməsi (nümunə)', nameEn: 'Performance Management (sample)', icon: 'target', sortOrder: 2, system: false, description: 'Sample module built only with the configuration tools' },
  { code: 'reports', nameAz: 'Hesabatlar', nameEn: 'Reports', icon: 'report', sortOrder: 3, system: true, description: 'Reports and exports' },
  { code: 'import', nameAz: 'Məlumatların idxalı', nameEn: 'Data import', icon: 'database', sortOrder: 4, system: true, description: 'Excel import of positions, units, headcount and evaluation answers' },
  { code: 'competency', nameAz: 'Səriştələr', nameEn: 'Competencies', icon: 'star', sortOrder: 3, system: true, description: 'Scale and competency libraries and the competency profiles of positions (stage G1)' },
  { code: 'admin', nameAz: 'İdarəetmə', nameEn: 'Administration', icon: 'settings', sortOrder: 5, system: true, description: 'Reserved for the Administrator permission level' },
];

type F = { code: string; az: string; en: string; type: string; required?: boolean; source?: string; multiple?: boolean; options?: [string, string, string][]; formula?: string; min?: string; max?: string; visibleIf?: string; def?: string };
const ENTITIES: { code: string; az: string; en: string; scopeField?: string; titleField?: string; workflow?: string; fields: F[] }[] = [
  { code: 'performance_cycle', az: 'Qiymətləndirmə dövrü', en: 'Performance cycle', titleField: 'name', fields: [
    { code: 'name', az: 'Ad', en: 'Name', type: 'text', required: true },
    { code: 'start_date', az: 'Başlama tarixi', en: 'Start date', type: 'date', required: true },
    { code: 'end_date', az: 'Bitmə tarixi', en: 'End date', type: 'date', required: true },
    { code: 'evaluation_type', az: 'Qiymətləndirmə növü', en: 'Evaluation type', type: 'select', options: [['annual', 'İllik', 'Annual'], ['mid_year', 'Yarımillik', 'Mid-year'], ['probation', 'Sınaq müddəti', 'Probation']] },
    { code: 'cycle_status', az: 'Status', en: 'Status', type: 'select', def: 'planned', options: [['planned', 'Planlaşdırılıb', 'Planned'], ['open', 'Açıq', 'Open'], ['closed', 'Bağlı', 'Closed']] },
  ] },
  { code: 'competency', az: 'Səriştə', en: 'Competency', titleField: 'name_en', fields: [
    { code: 'name_az', az: 'Ad (AZ)', en: 'Name (AZ)', type: 'text', required: true },
    { code: 'name_en', az: 'Ad (EN)', en: 'Name (EN)', type: 'text', required: true },
    { code: 'description', az: 'Təsvir', en: 'Description', type: 'textarea' },
    { code: 'category', az: 'Kateqoriya', en: 'Category', type: 'select', options: [['core', 'Əsas', 'Core'], ['leadership', 'Liderlik', 'Leadership'], ['functional', 'Funksional', 'Functional']] },
    { code: 'weight', az: 'Çəki, %', en: 'Weight, %', type: 'number', min: '0', max: '100' },
    { code: 'scale', az: 'Şkala', en: 'Scale', type: 'select', def: '5', options: [['5', '1–5', '1–5'], ['10', '1–10', '1–10']] },
    { code: 'active', az: 'Aktiv', en: 'Active', type: 'boolean', def: 'true' },
  ] },
  { code: 'competency_level', az: 'Səriştə səviyyəsi', en: 'Competency level', titleField: 'description_en', fields: [
    { code: 'competency', az: 'Səriştə', en: 'Competency', type: 'lookup', source: 'entity:competency', required: true },
    { code: 'level', az: 'Səviyyə', en: 'Level', type: 'number', required: true, min: '1', max: '10' },
    { code: 'description_az', az: 'Təsvir (AZ)', en: 'Description (AZ)', type: 'textarea' },
    { code: 'description_en', az: 'Təsvir (EN)', en: 'Description (EN)', type: 'textarea' },
    { code: 'score', az: 'Bal', en: 'Score', type: 'number', min: '0', max: '100' },
  ] },
  { code: 'employee_goal', az: 'İşçinin hədəfi', en: 'Employee goal', scopeField: 'employee', titleField: 'goal', fields: [
    { code: 'employee', az: 'İşçi', en: 'Employee', type: 'lookup', source: 'employees', required: true },
    { code: 'cycle', az: 'Dövr', en: 'Cycle', type: 'lookup', source: 'entity:performance_cycle' },
    { code: 'goal', az: 'Hədəf', en: 'Goal', type: 'text', required: true },
    { code: 'weight', az: 'Çəki, %', en: 'Weight, %', type: 'number', min: '0', max: '100' },
    { code: 'target', az: 'Plan', en: 'Target', type: 'number' },
    { code: 'actual', az: 'Fakt', en: 'Actual', type: 'number' },
    { code: 'score', az: 'Bal', en: 'Score', type: 'formula', formula: 'IF(target = 0, 0, ROUND(MIN(actual / target, 1.2) * 100, 1))' },
  ] },
  { code: 'performance_evaluation', az: 'Fəaliyyətin qiymətləndirilməsi', en: 'Performance evaluation', scopeField: 'employee', titleField: 'manager_comment', workflow: 'performance_review', fields: [
    { code: 'employee', az: 'İşçi', en: 'Employee', type: 'lookup', source: 'employees', required: true },
    { code: 'manager', az: 'Rəhbər', en: 'Manager', type: 'lookup', source: 'users' },
    { code: 'cycle', az: 'Qiymətləndirmə dövrü', en: 'Evaluation period', type: 'lookup', source: 'entity:performance_cycle', required: true },
    { code: 'goal_score', az: 'Hədəflər üzrə bal', en: 'Goal score', type: 'number', min: '0', max: '120', required: true },
    { code: 'competencies', az: 'Səriştələr', en: 'Competencies', type: 'lookup', source: 'entity:competency', multiple: true },
    { code: 'competency_score', az: 'Səriştələr üzrə bal', en: 'Competency score', type: 'number', min: '0', max: '100', required: true },
    { code: 'manager_comment', az: 'Rəhbərin rəyi', en: 'Manager comment', type: 'textarea' },
    { code: 'needs_plan', az: 'İnkişaf planı tələb olunur', en: 'Improvement plan needed', type: 'boolean' },
    { code: 'improvement_plan', az: 'İnkişaf planı', en: 'Improvement plan', type: 'textarea', visibleIf: 'needs_plan' },
    { code: 'final_score', az: 'Yekun bal', en: 'Final score', type: 'formula', formula: 'ROUND(goal_score * 60% + competency_score * 40%, 1)' },
    { code: 'rating', az: 'Yekun nəticə', en: 'Final result', type: 'formula', formula: 'IF(final_score >= 90, "A", IF(final_score >= 70, "B", IF(final_score >= 50, "C", "D")))' },
  ] },
];

const STATUSES: [string, string, string, boolean, boolean][] = [
  ['draft', 'Qaralama', 'Draft', true, false], ['submitted', 'Təqdim edilib', 'Submitted', false, false], ['manager_review', 'Rəhbərin baxışı', 'Manager review', false, false],
  ['hr_review', 'HR baxışı', 'HR review', false, false], ['approved', 'Təsdiqlənib', 'Approved', false, true], ['rejected', 'Rədd edilib', 'Rejected', false, false], ['closed', 'Bağlanıb', 'Closed', false, true],
];
const TRANSITIONS: [string, string, string[], 'EDIT' | 'APPROVE', boolean][] = [
  ['draft', 'submitted', [], 'EDIT', false], ['submitted', 'manager_review', [], 'EDIT', false], ['manager_review', 'hr_review', [], 'APPROVE', false],
  ['hr_review', 'approved', ['HR'], 'APPROVE', false], ['hr_review', 'rejected', ['HR'], 'APPROVE', true], ['rejected', 'draft', [], 'EDIT', false], ['approved', 'closed', ['HR'], 'APPROVE', false],
];

const col = (width: string, components: unknown[], card = false, titleAz = '', titleEn = '') => ({ width, card, titleAz, titleEn, components });
const grid = (entity: string, extra: Record<string, unknown> = {}) => ({ type: 'datagrid', entity, search: true, ...extra });
const PAGES: { slug: string; az: string; en: string; config: unknown }[] = [
  { slug: 'performance/dashboard', az: 'Fəaliyyət paneli', en: 'Performance Dashboard', config: { rows: [
    { columns: [col('full', [{ type: 'info', titleAz: 'Nümunə modul', titleEn: 'Sample module', tone: 'blue', textAz: 'Bu modul yalnız Admin panelindəki konfiqurasiya alətləri ilə qurulub: obyektlər, sahələr, iş axını və səhifələr.', textEn: 'This module is built only with the configuration tools of the Admin Panel: entities, fields, a workflow and pages.' }])] },
    { columns: [
      col('1/4', [{ type: 'kpi', labelAz: 'Qiymətləndirmə dövrləri', labelEn: 'Performance cycles', entity: 'performance_cycle', agg: 'count' }]),
      col('1/4', [{ type: 'kpi', labelAz: 'Qiymətləndirmələr', labelEn: 'Evaluations', entity: 'performance_evaluation', agg: 'count' }]),
      col('1/4', [{ type: 'kpi', labelAz: 'Orta yekun bal', labelEn: 'Average final score', entity: 'performance_evaluation', agg: 'avg', field: 'final_score' }]),
      col('1/4', [{ type: 'progress', labelAz: 'Orta hədəf icrası', labelEn: 'Average goal achievement', entity: 'employee_goal', agg: 'avg', field: 'score', max: 100 }]),
    ] },
    { columns: [
      col('1/2', [{ type: 'chart', titleAz: 'Status üzrə qiymətləndirmələr', titleEn: 'Evaluations by status', entity: 'performance_evaluation', groupBy: '@status', agg: 'count' }], true),
      col('1/2', [{ type: 'chart', titleAz: 'Nəticə üzrə orta bal', titleEn: 'Average score by result', entity: 'performance_evaluation', groupBy: 'rating', agg: 'avg', field: 'final_score' }], true),
    ] },
  ] } },
  { slug: 'performance/cycles', az: 'Qiymətləndirmə dövrləri', en: 'Performance Cycles', config: { rows: [{ columns: [col('full', [grid('performance_cycle', { filters: ['cycle_status'] })])] }] } },
  { slug: 'performance/goals', az: 'Hədəflər', en: 'Goals', config: { rows: [{ columns: [col('full', [grid('employee_goal')])] }] } },
  { slug: 'performance/competencies', az: 'Səriştələr', en: 'Competencies', config: { rows: [{ columns: [col('full', [{ type: 'tabs', items: [
    { titleAz: 'Səriştələr', titleEn: 'Competencies', components: [grid('competency', { filters: ['category'] })] },
    { titleAz: 'Səviyyələr', titleEn: 'Levels', components: [grid('competency_level')] },
  ] }])] }] } },
  { slug: 'performance/evaluations', az: 'Qiymətləndirmələr', en: 'Evaluations', config: { rows: [
    { columns: [col('full', [{ type: 'accordion', items: [{ titleAz: 'Yekun bal necə hesablanır', titleEn: 'How the final score is calculated', components: [{ type: 'text', textAz: 'Yekun bal = Hədəflər üzrə bal × 60% + Səriştələr üzrə bal × 40%. Düstur obyektin sahəsində saxlanılır və serverdə hesablanır.', textEn: 'Final score = Goal score × 60% + Competency score × 40%. The formula is stored on the entity field and calculated on the server.' }] }] }])] },
    { columns: [col('full', [grid('performance_evaluation', { filters: ['@status', 'rating'] })])] },
  ] } },
  { slug: 'reports/performance', az: 'Fəaliyyət hesabatları', en: 'Performance Reports', config: { rows: [
    { columns: [col('full', [{ type: 'heading', textAz: 'Fəaliyyət nəticələri', textEn: 'Performance results', level: '2' }])] },
    { columns: [col('full', [{ type: 'datagrid', entity: 'performance_evaluation', readOnly: true, search: true, columns: ['employee', 'cycle', 'goal_score', 'competency_score', 'final_score', 'rating'] }], true)] },
  ] } },
];

type M = { az: string; en: string; icon: string; route?: string; page?: string; module?: string; children?: M[] };
/** Links that exist only under Core HR (also used when an older database first gets the section). */
const CORE_LINKS: M[] = [
  { az: 'İşçilər', en: 'Employees', icon: 'users', route: '/core/employees' },
  { az: 'Məlumat keyfiyyəti', en: 'Data quality', icon: 'check', route: '/core/data-quality' },
];
/**
 * Core HR: the shared master data every module uses — structure, positions, employees.
 * Structure and Positions keep their routes and their permission (VIEW on the grading module,
 * ROUTE_MODULES in permissions.ts); only their place in the menu is Core HR.
 */
/** The structure archive (docs/11 step F): under Core HR, right after the Organisational Structure. */
const STRUCTURE_ARCHIVE_LINK: M = { az: 'Struktur arxivi', en: 'Structure archive', icon: 'history', route: '/structures/archive' };
const CORE_MENU: M[] = [
  { az: 'Təşkilati struktur', en: 'Organisational Structure', icon: 'sitemap', route: '/structures' },
  STRUCTURE_ARCHIVE_LINK,
  { az: 'Vəzifələr', en: 'Positions', icon: 'briefcase', route: '/positions' },
  ...CORE_LINKS,
];
const CORE_SECTION = { az: 'Əsas HR', en: 'Core HR' };
/**
 * The first links of the Grading section (2026-10-28): the daily screens show the active period, past
 * periods are read in the archive. `was` = the titles these links had before, renamed only while unchanged.
 */
const GRADING_PERIOD_MENU: (M & { was?: [string, string] })[] = [
  { az: 'Qiymətləndirmə', en: 'Evaluation', icon: 'clipboard', route: '/evaluation', was: ['Vəzifələrin qiymətləndirilməsi', 'Job Evaluation'] },
  { az: 'Nəticələr', en: 'Results', icon: 'award', route: '/grading', was: ['Dərəcələndirmə nəticələri', 'Grading Results'] },
  { az: 'Qiymətləndirmə dövrləri', en: 'Evaluation periods', icon: 'calendar', route: '/grading/periods' },
  { az: 'Dövrlərin arxivi', en: 'Period archive', icon: 'history', route: '/grading/archive' },
  { az: 'Dövrlərin müqayisəsi', en: 'Compare periods', icon: 'chart', route: '/grading/compare' },
];
const MENU: M[] = [
  { az: 'Əsas panel', en: 'Dashboard', icon: 'home', route: '/' },
  { ...CORE_SECTION, icon: 'users', module: 'core', children: CORE_MENU },
  { az: 'Dərəcələndirmə', en: 'Grading', icon: 'award', module: 'grading', children: [
    ...GRADING_PERIOD_MENU,
    { az: 'Dərəcə strukturu', en: 'Grade Structure', icon: 'stairs', route: '/grade-structure' },
    { az: 'Əmək haqqı strukturu', en: 'Salary Structure', icon: 'wallet', route: '/salary-structure' },
    { az: 'Büdcə təhlili', en: 'Budget Analysis', icon: 'pie', route: '/budget' },
    { az: 'Ssenari təhlili (What-If)', en: 'What-If', icon: 'flask', route: '/what-if' },
  ] },
  { az: 'Fəaliyyət', en: 'Performance', icon: 'target', module: 'performance', children: [
    { az: 'Fəaliyyət paneli', en: 'Performance Dashboard', icon: 'chart', page: 'performance/dashboard' },
    { az: 'Qiymətləndirmə dövrləri', en: 'Performance Cycles', icon: 'calendar', page: 'performance/cycles' },
    { az: 'Hədəflər', en: 'Goals', icon: 'target', page: 'performance/goals' },
    { az: 'Səriştələr', en: 'Competencies', icon: 'star', page: 'performance/competencies' },
    { az: 'Qiymətləndirmələr', en: 'Evaluations', icon: 'check', page: 'performance/evaluations' },
  ] },
  { az: 'Hesabatlar', en: 'Reports', icon: 'report', children: [
    { az: 'Dərəcələndirmə hesabatları', en: 'Grading Reports', icon: 'report', route: '/reports' },
    { az: 'Fəaliyyət hesabatları', en: 'Performance Reports', icon: 'chart', page: 'reports/performance' },
  ] },
  { az: 'İdarəetmə', en: 'Administration', icon: 'settings', children: [
    { az: 'Model versiyaları', en: 'Grading Models', icon: 'layers', route: '/admin' },
    { az: 'İstifadəçilər və giriş', en: 'Users & Access', icon: 'users', route: '/admin/users' },
    { az: 'Girişin idarə edilməsi', en: 'Access Management', icon: 'lock', route: '/admin/access' },
    { az: 'Modulların idarə edilməsi', en: 'Module Management', icon: 'box', route: '/admin/modules' },
    { az: 'Menyunun idarə edilməsi', en: 'Menu Management', icon: 'menu', route: '/admin/menu' },
    { az: 'Səhifə qurucusu', en: 'Page Builder', icon: 'layout', route: '/admin/pages' },
    { az: 'Obyektlər və formalar', en: 'Entities & Forms', icon: 'database', route: '/admin/entities' },
    { az: 'İş axınları', en: 'Workflows', icon: 'flow', route: '/admin/workflows' },
    { az: 'Brendinq / Görünüş', en: 'Branding / Appearance', icon: 'palette', route: '/admin/branding' },
    { az: 'Soraqçalar', en: 'Lookups', icon: 'menu', route: '/admin/lookups' },
    { az: 'Audit jurnalı', en: 'Audit Log', icon: 'history', route: '/audit' },
  ] },
  { az: 'Tənzimləmələr', en: 'Settings', icon: 'settings', route: '/settings' },
];

export async function ensurePlatformDefaults(): Promise<string[]> {
  // the company of the installation and its licence, for databases that predate licensing
  const done: string[] = [...(await ensureLicensing()), ...(await ensureCore())];
  for (const m of MODULES) {
    if (!(await db.module.findUnique({ where: { code: m.code } }))) { await db.module.create({ data: m }); done.push(`module ${m.code}`); }
  }
  const modules = new Map((await db.module.findMany()).map((m) => [m.code, m]));

  // default role permissions, so the built-in screens behave exactly as before
  for (const role of await db.role.findMany()) {
    for (const [code, actions] of [['grading', LEVEL_DEFAULTS[role.permission]], ['performance', LEVEL_DEFAULTS[role.permission]], ['reports', ['VIEW', 'EXPORT']],
      // import: only roles that may edit; viewers and structure managers get nothing
      ['import', role.permission === 'HR' ? ['VIEW', 'CREATE', 'EDIT', 'EXPORT'] : []],
      // core HR master data: HR maintains it, everyone else reads it (a Structure Manager within their units)
      ['core', role.permission === 'HR' ? ['VIEW', 'CREATE', 'EDIT', 'EXPORT'] : ['VIEW', 'EXPORT']]] as [string, Action[]][]) {
      if (role.permission !== 'ADMIN' && (await seedRoleDefaults(role.code, role.permission, code, actions ?? []))) done.push(`permissions ${role.code} → ${code}`);
    }
  }

  // sample Performance Management configuration
  const perf = modules.get('performance')!;
  if (!(await db.entity.count({ where: { moduleId: perf.id } }))) {
    const wf = await db.workflow.create({ data: { code: 'performance_review', nameAz: 'Qiymətləndirmənin təsdiqi', nameEn: 'Performance review', statuses: { create: STATUSES.map(([code, nameAz, nameEn, isInitial, readOnly], i) => ({ code, nameAz, nameEn, isInitial, readOnly, sortOrder: i + 1 })) }, transitions: { create: TRANSITIONS.map(([fromCode, toCode, roles, permission, commentRequired]) => ({ fromCode, toCode, roles: JSON.stringify(roles), permission, commentRequired })) } } });
    for (const e of ENTITIES) {
      await db.entity.create({ data: {
        code: e.code, nameAz: e.az, nameEn: e.en, moduleId: perf.id, scopeField: e.scopeField ?? null, titleField: e.titleField ?? null, workflowId: e.workflow ? wf.id : null,
        fields: { create: e.fields.map((f, i) => ({ code: f.code, labelAz: f.az, labelEn: f.en, type: f.type, required: f.required ?? false, source: f.source ?? null, multiple: f.multiple ?? false, formula: f.formula ?? null, min: f.min ?? null, max: f.max ?? null, visibleIf: f.visibleIf ?? null, defaultValue: f.def ?? null, sortOrder: i + 1, options: JSON.stringify((f.options ?? []).map(([value, labelAz, labelEn]) => ({ value, labelAz, labelEn }))) })) },
      } });
    }
    for (const p of PAGES) {
      const config = JSON.stringify(p.config as PageConfig);
      await db.page.create({ data: { slug: p.slug, titleAz: p.az, titleEn: p.en, moduleId: perf.id, status: 'PUBLISHED', config, draftConfig: config, publishedAt: new Date(), updatedBy: 'System' } });
    }
    done.push(`sample module: ${ENTITIES.length} entities, ${PAGES.length} pages, 1 workflow`);
  }

  if (!(await db.menuItem.count())) {
    const pages = new Map((await db.page.findMany()).map((p) => [p.slug, p.id]));
    const add = async (items: M[], parentId: number | null) => {
      for (const [i, it] of items.entries()) {
        const row = await db.menuItem.create({ data: { parentId, type: it.children ? 'SECTION' : 'LINK', titleAz: it.az, titleEn: it.en, icon: it.icon, route: it.route ?? null, pageId: it.page ? pages.get(it.page) ?? null : null, moduleId: it.module ? modules.get(it.module)?.id ?? null : null, sortOrder: i + 1, system: true } });
        if (it.children) await add(it.children, row.id);
      }
    };
    await add(MENU, null);
    done.push('menu');
  }
  // databases whose menu was created before the import screen existed
  if (!(await db.menuItem.count({ where: { route: '/import' } }))) {
    const reports = await db.menuItem.findFirst({ where: { parentId: null, type: 'SECTION', titleEn: 'Reports' } });
    await db.menuItem.create({ data: { parentId: null, type: 'LINK', titleAz: 'Məlumatların idxalı', titleEn: 'Data import', icon: 'database', route: '/import', moduleId: modules.get('import')?.id ?? null, sortOrder: reports?.sortOrder ?? 4, system: true } });
    done.push('menu: data import');
  }
  done.push(...(await ensureCoreMenuAndEmployees(modules)));
  done.push(...(await ensureCoreHrNavigation()));
  done.push(...(await ensureGradingPeriodNavigation()));
  done.push(...(await ensureStructureArchiveNavigation()));
  done.push(...(await ensureCoreAccessSplit()));
  done.push(...(await ensureLookupAccess()));
  done.push(...(await ensureCompetencyFoundation(modules)));
  done.push(...(await ensureCompetencyAssessment()));
  done.push(...(await ensureCompetencyArchive()));
  return done;
}

/** Marks that the competency rights were given to the HR roles once (G1), so rights changed later are left alone. */
export const COMPETENCY_ACCESS_MARKER = 'migration.g1.competency-access';
/** Marks that the sample Performance module was taken out of the menu once (decision 8, 2026-10-30). */
export const SAMPLE_HIDDEN_MARKER = 'migration.g1.performance-sample-hidden';
const COMPETENCY_SECTION: M = { az: 'Səriştələr', en: 'Competencies', icon: 'star', module: 'competency', children: [
  { az: 'Səriştə kitabxanası', en: 'Competency library', icon: 'star', route: '/competencies' },
  { az: 'Vəzifə profilləri', en: 'Position profiles', icon: 'briefcase', route: '/competencies/profiles' },
  { az: 'Şkalalar', en: 'Rating scales', icon: 'stairs', route: '/competencies/scales' },
] };

/**
 * Competencies, stage G1 (docs/12), on every database, idempotent:
 *  - the system scale 1–5 of each company (version 1, active, standard explanations to edit);
 *  - once (marker): HR-level roles get VIEW, CREATE, EDIT and APPROVE on the competency module (the Administrator
 *    has every right anyway; viewers and structure managers get nothing — decision 9);
 *  - the menu section, once (a link with its route anywhere means nothing is added), right after Grading;
 *  - once (marker): the sample Performance module leaves the menu (its items are hidden, not deleted; its
 *    records, pages and rights stay — decision 8).
 */
async function ensureCompetencyFoundation(modules: Map<string, { id: number }>): Promise<string[]> {
  const done: string[] = [];
  for (const c of await db.company.findMany({ select: { id: true } })) if (await ensureSystemScale(c.id)) done.push(`competency: system scale 1–5 (company ${c.id})`);

  if (!(await db.systemSetting.findUnique({ where: { key: COMPETENCY_ACCESS_MARKER } }))) {
    const rows: { role: string; action: Action }[] = [];
    for (const role of await db.role.findMany({ where: { permission: 'HR' } })) {
      const actions: Action[] = ['VIEW', 'CREATE', 'EDIT', 'APPROVE'];
      if (await seedRoleDefaults(role.code, role.permission, 'competency', actions)) rows.push(...actions.map((action) => ({ role: role.code, action })));
    }
    await db.systemSetting.create({ data: { key: COMPETENCY_ACCESS_MARKER, value: JSON.stringify({ at: new Date().toISOString(), rows: rows.length }) } });
    if (rows.length) {
      await audit({ name: 'System (setup)' }, rows.map((r) => ({ action: 'UPDATE', entity: 'Permission · role', entityLabel: r.role, field: `module:competency ${r.action}`, oldValue: 'inherit', newValue: 'allow', moduleCode: 'admin', description: 'G1: competency module — HR manages libraries and profiles' })));
      done.push(`permissions: competency module for HR roles (${rows.length} grant row(s))`);
    }
  }

  if (!(await db.menuItem.count({ where: { route: '/competencies' } }))) {
    const top = await db.menuItem.findMany({ where: { parentId: null }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    const grading = top.find((i) => i.type === 'SECTION' && i.moduleId === modules.get('grading')?.id);
    const at = grading ? top.indexOf(grading) + 1 : top.length;
    const section = await db.menuItem.create({ data: { parentId: null, type: 'SECTION', titleAz: COMPETENCY_SECTION.az, titleEn: COMPETENCY_SECTION.en, icon: COMPETENCY_SECTION.icon, moduleId: modules.get('competency')?.id ?? null, sortOrder: at + 1, system: true } });
    for (const [i, it] of COMPETENCY_SECTION.children!.entries()) await db.menuItem.create({ data: { parentId: section.id, type: 'LINK', titleAz: it.az, titleEn: it.en, icon: it.icon, route: it.route!, sortOrder: i + 1, system: true } });
    const order = [...top.slice(0, at), section, ...top.slice(at)];
    for (const [i, l] of order.entries()) if (l.sortOrder !== i + 1) await db.menuItem.update({ where: { id: l.id }, data: { sortOrder: i + 1 } });
    done.push('menu: competencies');
  }

  if (!(await db.systemSetting.findUnique({ where: { key: SAMPLE_HIDDEN_MARKER } }))) {
    const perf = modules.get('performance');
    const pages = perf ? (await db.page.findMany({ where: { moduleId: perf.id }, select: { id: true } })).map((p) => p.id) : [];
    const items = await db.menuItem.findMany({ where: { system: true, visible: true, OR: [...(perf ? [{ moduleId: perf.id, parentId: null }] : []), ...(pages.length ? [{ pageId: { in: pages } }] : [])] } });
    for (const it of items) await db.menuItem.update({ where: { id: it.id }, data: { visible: false } });
    await db.systemSetting.create({ data: { key: SAMPLE_HIDDEN_MARKER, value: JSON.stringify({ at: new Date().toISOString(), items: items.map((i) => i.id) }) } });
    if (items.length) {
      await audit({ name: 'System (setup)' }, items.map((i) => ({ action: 'UPDATE', entity: 'Menu item', entityLabel: i.titleEn, entityId: String(i.id), field: 'visible', oldValue: true, newValue: false, moduleCode: 'admin', description: 'Decision 8 (2026-10-30): the sample Performance module is hidden from the menu; its data is kept' })));
      done.push(`menu: sample Performance module hidden (${items.length} item(s))`);
    }
  }
  return done;
}

/** Marks that the reference lists got their own resource once (roadmap B4.1). */
export const LOOKUP_ACCESS_MARKER = 'migration.b41.lookups-access';

/**
 * Roadmap B4.1, once per database: the reference lists get the resource core:lookups with exactly the
 * rights they had (copyCoreRightsToLookups). After the marker is set it never runs again, so rights an
 * administrator changes later are left alone. A new installation runs it with its default permissions.
 */
async function ensureLookupAccess(): Promise<string[]> {
  if (await db.systemSetting.findUnique({ where: { key: LOOKUP_ACCESS_MARKER } })) return [];
  const rows = await copyCoreRightsToLookups();
  await db.systemSetting.create({ data: { key: LOOKUP_ACCESS_MARKER, value: JSON.stringify({ at: new Date().toISOString(), rows: rows.length }) } });
  if (rows.length) {
    await audit({ name: 'System (setup)' }, rows.map((r) => ({
      action: 'UPDATE', entity: `Permission · ${r.subjectType === 'USER' ? 'user' : 'role'}`, entityLabel: r.subjectKey, field: `${r.resource} ${r.action}`,
      oldValue: 'inherit', newValue: r.allow ? 'allow' : 'deny', moduleCode: 'admin', description: 'B4.1: reference lists got their own resource (same effective rights)',
    })));
  }
  return [`permissions: reference lists got the resource core:lookups (${rows.length} grant row(s))`];
}

/** Marks that the structure / position rights were split from grading once (roadmap B1). */
export const CORE_ACCESS_MARKER = 'migration.b1.core-access';

/**
 * Roadmap B1, once per database: Organisational Structure and Positions get their own resources,
 * carrying exactly the rights the grading module gives today (copyGradingRightsToCore). After the
 * marker is set it never runs again, so rights an administrator changes later are left alone.
 * A new installation runs it right after its default role permissions are created.
 */
async function ensureCoreAccessSplit(): Promise<string[]> {
  if (await db.systemSetting.findUnique({ where: { key: CORE_ACCESS_MARKER } })) return [];
  const rows = await copyGradingRightsToCore();
  await db.systemSetting.create({ data: { key: CORE_ACCESS_MARKER, value: JSON.stringify({ at: new Date().toISOString(), rows: rows.length }) } });
  if (rows.length) {
    await audit({ name: 'System (setup)' }, rows.map((r) => ({
      action: 'UPDATE', entity: `Permission · ${r.subjectType === 'USER' ? 'user' : 'role'}`, entityLabel: r.subjectKey, field: `${r.resource} ${r.action}`,
      oldValue: 'inherit', newValue: r.allow ? 'allow' : 'deny', moduleCode: 'admin', description: 'B1: structure / position rights split from grading (same effective rights)',
    })));
  }
  return [`permissions: structure and positions split from grading (${rows.length} grant row(s))`];
}

/**
 * Databases whose menu predates the separate Core HR navigation (roadmap phase A): Organisational
 * Structure and Positions move from the Grading section to Core HR, in the order Structure,
 * Positions, Employees, Data quality. Only system items still in their default place are touched —
 * a link or a title an administrator changed is left as it is. Nothing is deleted or created,
 * routes and permissions are unchanged, and running it again changes nothing.
 */
async function ensureCoreHrNavigation(): Promise<string[]> {
  const done: string[] = [];
  const employees = await db.menuItem.findFirst({ where: { route: '/core/employees', system: true, parent: { type: 'SECTION', system: true } } });
  if (!employees?.parentId) return done;
  const core = await db.menuItem.findUniqueOrThrow({ where: { id: employees.parentId } });
  const grading = await db.menuItem.findFirst({ where: { parentId: null, type: 'SECTION', system: true, module: { code: 'grading' } } });
  if (core.titleAz === 'Əsas HR məlumatları') {
    await db.menuItem.update({ where: { id: core.id }, data: { titleAz: CORE_SECTION.az } });
    done.push('menu: Core HR title');
  }
  let moved = 0;
  for (const route of ['/structures', '/positions']) {
    const item = grading ? await db.menuItem.findFirst({ where: { route, system: true, type: 'LINK', parentId: grading.id } }) : null;
    if (!item) continue;
    await db.menuItem.update({ where: { id: item.id }, data: { parentId: core.id } });
    moved++;
  }
  if (moved) {
    // the Core HR links in their agreed order (the structure archive after the structure); any other link follows them
    const order = CORE_MENU.map((m) => m.route!);
    const links = await db.menuItem.findMany({ where: { parentId: core.id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    const sorted = [...links.filter((l) => l.system && order.includes(l.route ?? '')).sort((a, b) => order.indexOf(a.route!) - order.indexOf(b.route!)), ...links.filter((l) => !(l.system && order.includes(l.route ?? '')))];
    for (const [i, l] of sorted.entries()) if (l.sortOrder !== i + 1) await db.menuItem.update({ where: { id: l.id }, data: { sortOrder: i + 1 } });
    done.push(`menu: ${moved} link(s) moved from Grading to Core HR`);
  }
  return done;
}

/**
 * Databases set up before the period archive (2026-10-28): adds the "Period archive" and "Compare periods"
 * links to the Grading section once and puts its first five links in the agreed order — only when a link was
 * added, so an order an administrator set later is kept. The two daily links get their short titles only
 * while they still carry the earlier default ones. Nothing is deleted; running it again changes nothing.
 */
async function ensureGradingPeriodNavigation(): Promise<string[]> {
  const done: string[] = [];
  const results = await db.menuItem.findFirst({ where: { route: '/grading', system: true, type: 'LINK' } });
  if (!results?.parentId) return done;
  let added = 0;
  for (const it of GRADING_PERIOD_MENU) {
    const item = await db.menuItem.findFirst({ where: { route: it.route } });
    if (!item) {
      await db.menuItem.create({ data: { parentId: results.parentId, type: 'LINK', titleAz: it.az, titleEn: it.en, icon: it.icon, route: it.route ?? null, sortOrder: results.sortOrder, system: true } });
      added++;
    } else if (it.was && item.system && item.titleAz === it.was[0] && item.titleEn === it.was[1]) {
      await db.menuItem.update({ where: { id: item.id }, data: { titleAz: it.az, titleEn: it.en } });
      done.push(`menu: "${it.was[0]}" → "${it.az}"`);
    }
  }
  if (added) {
    const order = GRADING_PERIOD_MENU.map((m) => m.route!);
    const links = await db.menuItem.findMany({ where: { parentId: results.parentId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    const sorted = [...links.filter((l) => order.includes(l.route ?? '')).sort((a, b) => order.indexOf(a.route!) - order.indexOf(b.route!)), ...links.filter((l) => !order.includes(l.route ?? ''))];
    for (const [i, l] of sorted.entries()) if (l.sortOrder !== i + 1) await db.menuItem.update({ where: { id: l.id }, data: { sortOrder: i + 1 } });
    done.push(`menu: ${added} grading period link(s)`);
  }
  return done;
}

/**
 * The structure archive link (docs/11 step F), once: in the section of the Organisational Structure link, right after
 * it; the links after it move one place down. A link with this route anywhere (an administrator may have moved it)
 * means nothing is added, so running it again changes nothing. A new database gets it the same way.
 */
async function ensureStructureArchiveNavigation(): Promise<string[]> {
  if (await db.menuItem.count({ where: { route: STRUCTURE_ARCHIVE_LINK.route } })) return [];
  const structures = await db.menuItem.findFirst({ where: { route: '/structures', type: 'LINK' }, orderBy: { id: 'asc' } });
  if (!structures?.parentId) return [];
  const it = STRUCTURE_ARCHIVE_LINK;
  const links = await db.menuItem.findMany({ where: { parentId: structures.parentId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  const created = await db.menuItem.create({ data: { parentId: structures.parentId, type: 'LINK', titleAz: it.az, titleEn: it.en, icon: it.icon, route: it.route!, sortOrder: structures.sortOrder + 1, system: true } });
  const order = links.flatMap((l) => (l.id === structures.id ? [l, created] : [l]));
  for (const [i, l] of order.entries()) if (l.sortOrder !== i + 1) await db.menuItem.update({ where: { id: l.id }, data: { sortOrder: i + 1 } });
  return ['menu: structure archive'];
}

/**
 * Databases configured before the core master data existed: adds the Core HR menu and the lookup
 * administration link, and points the sample performance records to the core Employee master
 * instead of the sample "employee" entity — only while that entity holds no records, so no data
 * is ever moved or lost. The old entity is deactivated, not deleted.
 */
async function ensureCoreMenuAndEmployees(modules: Map<string, { id: number }>): Promise<string[]> {
  const done: string[] = [];
  if (!(await db.menuItem.count({ where: { route: '/core/employees' } }))) {
    const old = await db.menuItem.findFirst({ where: { route: '/e/employee' } });
    const dash = await db.menuItem.findFirst({ where: { parentId: null, route: '/' } });
    const section = await db.menuItem.create({ data: { parentId: null, type: 'SECTION', titleAz: CORE_SECTION.az, titleEn: CORE_SECTION.en, icon: 'users', moduleId: modules.get('core')?.id ?? null, sortOrder: dash?.sortOrder ?? 1, system: true } });
    for (const [i, it] of CORE_LINKS.entries()) await db.menuItem.create({ data: { parentId: section.id, type: 'LINK', titleAz: it.az, titleEn: it.en, icon: it.icon, route: it.route ?? null, sortOrder: i + 1, system: true } });
    if (old) await db.menuItem.delete({ where: { id: old.id } });
    done.push('menu: core HR');
  }
  // evaluation periods (B6, 2026-10-27): below Grading Results
  if (!(await db.menuItem.count({ where: { route: '/grading/periods' } }))) {
    const results = await db.menuItem.findFirst({ where: { route: '/grading' } });
    if (results) {
      await db.menuItem.create({ data: { parentId: results.parentId, type: 'LINK', titleAz: 'Qiymətləndirmə dövrləri', titleEn: 'Evaluation periods', icon: 'calendar', route: '/grading/periods', sortOrder: results.sortOrder, system: true } });
      done.push('menu: evaluation periods');
    }
  }
  if (!(await db.menuItem.count({ where: { route: '/admin/lookups' } }))) {
    const admin = await db.menuItem.findFirst({ where: { parentId: null, type: 'SECTION', titleEn: 'Administration' } });
    if (admin) {
      const branding = await db.menuItem.findFirst({ where: { parentId: admin.id, route: '/admin/branding' } });
      await db.menuItem.create({ data: { parentId: admin.id, type: 'LINK', titleAz: 'Soraqçalar', titleEn: 'Lookups', icon: 'menu', route: '/admin/lookups', sortOrder: branding?.sortOrder ?? 90, system: true } });
      done.push('menu: lookups');
    }
  }
  const sample = await db.entity.findUnique({ where: { code: 'employee' }, include: { _count: { select: { records: true } } } });
  if (sample && sample.active && sample._count.records === 0) {
    const fields = await db.entityField.findMany({ where: { source: 'entity:employee' } });
    for (const f of fields) await db.entityField.update({ where: { id: f.id }, data: { source: 'employees' } });
    await db.entity.update({ where: { id: sample.id }, data: { active: false } });
    for (const p of await db.page.findMany({ where: { slug: 'performance/dashboard' } })) {
      const swap = (c: string) => c.replace('{"type":"kpi","labelAz":"İşçilər","labelEn":"Employees","entity":"employee","agg":"count"}', '{"type":"kpi","labelAz":"Qiymətləndirmə dövrləri","labelEn":"Performance cycles","entity":"performance_cycle","agg":"count"}');
      if (swap(p.config) !== p.config || swap(p.draftConfig) !== p.draftConfig) await db.page.update({ where: { id: p.id }, data: { config: swap(p.config), draftConfig: swap(p.draftConfig) } });
    }
    done.push(`performance records → core employees (${fields.length} fields)`);
  }
  return done;
}

/** Marks that the rater screen was opened to the non-HR roles once (G2), so rights changed later are left alone. */
export const COMPETENCY_ASSESS_MARKER = 'migration.g2.competency-assess';
const ASSESSMENT_LINKS: M[] = [
  { az: 'Qiymətləndirmə modelləri', en: 'Assessment models', icon: 'layers', route: '/competencies/models' },
  { az: 'Səriştə dövrləri', en: 'Competency periods', icon: 'calendar', route: '/competencies/periods' },
  { az: 'Mənim qiymətləndirmələrim', en: 'My assessments', icon: 'clipboard', route: '/my/assessments' },
  { az: 'Mənim nəticələrim', en: 'My results', icon: 'award', route: '/my/results' },
];

/**
 * Competency assessment, stage G2 (docs/12), on every database, idempotent:
 *  - the menu links of models, periods, the rater's work list and the employee's own results, each once (a link with
 *    its route anywhere means nothing is added), at the end of the Competencies section;
 *  - once (marker): roles below HR level get VIEW and EDIT on competency:assess — the rater screen. Whom a user may
 *    rate is decided by the assignment of the rater on each assessment, on the server; HR inherits the module rights.
 */
async function ensureCompetencyAssessment(): Promise<string[]> {
  const done: string[] = [];
  const library = await db.menuItem.findFirst({ where: { route: '/competencies', type: 'LINK' }, orderBy: { id: 'asc' } });
  if (library?.parentId) {
    let order = (await db.menuItem.aggregate({ where: { parentId: library.parentId }, _max: { sortOrder: true } }))._max.sortOrder ?? 0;
    let added = 0;
    for (const it of ASSESSMENT_LINKS) {
      if (await db.menuItem.count({ where: { route: it.route } })) continue;
      await db.menuItem.create({ data: { parentId: library.parentId, type: 'LINK', titleAz: it.az, titleEn: it.en, icon: it.icon, route: it.route!, sortOrder: ++order, system: true } });
      added++;
    }
    if (added) done.push(`menu: competency assessment (${added} link(s))`);
  }
  if (!(await db.systemSetting.findUnique({ where: { key: COMPETENCY_ASSESS_MARKER } }))) {
    const rows: { role: string; action: Action }[] = [];
    for (const role of await db.role.findMany({ where: { permission: { notIn: ['ADMIN', 'HR'] } } })) {
      for (const action of ['VIEW', 'EDIT'] as Action[]) {
        const key = { subjectType: 'ROLE', subjectKey: role.code, resource: 'competency:assess', action };
        if (await db.permissionGrant.findUnique({ where: { subjectType_subjectKey_resource_action: key } })) continue;
        await db.permissionGrant.create({ data: { ...key, allow: true } });
        rows.push({ role: role.code, action });
      }
    }
    await db.systemSetting.create({ data: { key: COMPETENCY_ASSESS_MARKER, value: JSON.stringify({ at: new Date().toISOString(), rows: rows.length }) } });
    if (rows.length) {
      await audit({ name: 'System (setup)' }, rows.map((r) => ({ action: 'UPDATE', entity: 'Permission · role', entityLabel: r.role, field: `competency:assess ${r.action}`, oldValue: 'inherit', newValue: 'allow', moduleCode: 'admin', description: 'G2: the rater screen — whom a user rates is decided per assessment' })));
      done.push(`permissions: rater screen for ${new Set(rows.map((r) => r.role)).size} role(s)`);
    }
  }
  return done;
}

const ARCHIVE_LINKS: M[] = [
  { az: 'Dövrlərin arxivi', en: 'Period archive', icon: 'folder', route: '/competencies/archive' },
  { az: 'Dövrlərin müqayisəsi', en: 'Period comparison', icon: 'chart', route: '/competencies/compare' },
];

/**
 * Competency periods, stage G3 (docs/12 §7), on every database, idempotent: the menu links of the period archive and the
 * comparison of periods, each once (a link with its route anywhere means nothing is added), right after the periods
 * link of the Competencies section. No right is granted: both pages use competency:participants, which already decides
 * who sees assessment results.
 */
async function ensureCompetencyArchive(): Promise<string[]> {
  const periods = await db.menuItem.findFirst({ where: { route: '/competencies/periods', type: 'LINK' }, orderBy: { id: 'asc' } });
  if (!periods?.parentId) return [];
  const missing = [];
  for (const it of ARCHIVE_LINKS) if (!(await db.menuItem.count({ where: { route: it.route } }))) missing.push(it);
  if (!missing.length) return [];
  // make room right after the periods link, keeping the order of what follows
  await db.menuItem.updateMany({ where: { parentId: periods.parentId, sortOrder: { gt: periods.sortOrder } }, data: { sortOrder: { increment: missing.length } } });
  for (const [i, it] of missing.entries()) await db.menuItem.create({ data: { parentId: periods.parentId, type: 'LINK', titleAz: it.az, titleEn: it.en, icon: it.icon, route: it.route!, sortOrder: periods.sortOrder + i + 1, system: true } });
  return [`menu: competency period archive (${missing.length} link(s))`];
}
