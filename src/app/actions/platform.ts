'use server';

// Platform configuration (modules, menu, pages, entities, fields, workflows, permissions) and the
// records of configurable entities. Configuration is administrator-only and fully audited; record
// actions check the permission grant AND the organisational scope on the server.

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { db } from '@/server/db';
import { allowed, authorize, getScope, getSession, permit } from '@/server/auth';
import { audit, diffEntries, type AuditEntry } from '@/server/audit';
import { RuleError } from '@/server/model-repo';
import { getLocale } from '@/i18n/server';
import { ICON_NAMES } from '@/platform/icons';
import { ACTIONS, entityRes, setGrants, type Action, type GrantValue } from '@/platform/permissions';
import { ACCESS_MODES, isInternalRoute, sanitizeConfig, SLUG } from '@/platform/pages';
import { readPrefs } from '@/platform/menu';
import {
  checkAttachment, createRecord, deleteRecord, EntityError, FIELD_TYPES, formulaProblems, loadEntity, LOOKUP_SOURCES,
  transitionRecord, updateRecord, type Input,
} from '@/platform/entities';
import { validate } from '@/engine/expression';
import { code, flag, InputError, int, raw, required, run, text, type ActionResult } from './helpers';

const admin = () => authorize('ADMIN');
const done = (msg = 'Saved') => { revalidatePath('/', 'layout'); return msg; };
const idOf = (fd: FormData, key = 'id') => (text(fd, key) ? Number(text(fd, key)) : null);
const optional = (fd: FormData, key: string) => text(fd, key) || null;
const icon = (fd: FormData) => (ICON_NAMES.includes(text(fd, 'icon')) ? text(fd, 'icon') : 'dot');
const jsonList = (fd: FormData, key: string) => JSON.stringify(fd.getAll(key).map(String).filter(Boolean));

async function wrap<T>(fn: () => Promise<{ ok?: string; data?: T } | string | void>): Promise<ActionResult<T>> {
  // EntityError carries a message meant for the person filling in the form
  return run(async () => { try { return await fn(); } catch (e) { if (e instanceof EntityError) throw new InputError(e.message); throw e; } });
}

// ---- sidebar preferences (per user) -------------------------------------------------------------

async function savePrefs(change: (p: ReturnType<typeof readPrefs>) => void) {
  const user = await getSession();
  if (!user) return;
  const prefs = readPrefs(user.prefs);
  change(prefs);
  await db.user.update({ where: { id: user.id }, data: { prefs: JSON.stringify(prefs) } });
  revalidatePath('/', 'layout');
}
export async function toggleSidebarAction() {
  await savePrefs((p) => { p.collapsed = !p.collapsed; });
}
export async function toggleSectionAction(fd: FormData) {
  const id = Number(fd.get('id'));
  if (!Number.isInteger(id)) return;
  await savePrefs((p) => { p.closed = p.closed.includes(id) ? p.closed.filter((x) => x !== id) : [...p.closed, id]; });
}

// ---- modules ------------------------------------------------------------------------------------

export async function saveModuleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const id = idOf(fd);
    const after = { nameAz: required(fd, 'nameAz', 'Name (AZ)'), nameEn: required(fd, 'nameEn', 'Name (EN)'), icon: icon(fd), description: optional(fd, 'description'), sortOrder: int(fd, 'sortOrder', 'Order'), active: flag(fd, 'active') };
    if (id) {
      const before = await db.module.findUnique({ where: { id } });
      if (!before) throw new InputError('Module not found.');
      if (before.system && !after.active) throw new InputError('A system module cannot be deactivated.');
      await db.module.update({ where: { id }, data: after });
      await audit(user, diffEntries('Module', before.code, before, after));
    } else {
      const c = code(fd, 'code');
      await db.module.create({ data: { ...after, code: c } });
      // every role starts with the default permissions of its level on the new module
      const { seedRoleDefaults } = await import('@/platform/permissions');
      for (const r of await db.role.findMany()) if (r.permission !== 'ADMIN') await seedRoleDefaults(r.code, r.permission, c);
      await audit(user, { action: 'CREATE', entity: 'Module', entityLabel: c, newValue: after.nameEn });
    }
    return done();
  });
}

export async function toggleModuleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const m = await db.module.findUnique({ where: { id: idOf(fd) ?? 0 } });
    if (!m) throw new InputError('Module not found.');
    const active = flag(fd, 'active');
    if (m.system && !active) throw new InputError('A system module cannot be deactivated.');
    await db.module.update({ where: { id: m.id }, data: { active } });
    await audit(user, diffEntries('Module', m.code, m, { active }));
    return done(active ? 'Activated' : 'Deactivated');
  });
}

export async function deleteModuleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const m = await db.module.findUnique({ where: { id: idOf(fd) ?? 0 }, include: { _count: { select: { pages: true, entities: true, menuItems: true } } } });
    if (!m) throw new InputError('Module not found.');
    if (m.system) throw new RuleError('A system module cannot be deleted.');
    if (m._count.pages + m._count.entities + m._count.menuItems > 0) throw new RuleError('Pages, entities or menu items belong to this module, so it cannot be deleted. Deactivate it instead.');
    await db.permissionGrant.deleteMany({ where: { resource: `module:${m.code}` } });
    await db.module.delete({ where: { id: m.id } });
    await audit(user, { action: 'DELETE', entity: 'Module', entityLabel: m.code, oldValue: m.nameEn });
    return done('Deleted');
  });
}

// ---- menu ---------------------------------------------------------------------------------------

export async function saveMenuItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const id = idOf(fd);
    const type = text(fd, 'type') === 'SECTION' ? 'SECTION' : 'LINK';
    const parentId = idOf(fd, 'parentId');
    const pageId = type === 'LINK' ? idOf(fd, 'pageId') : null;
    const route = type === 'LINK' && !pageId ? text(fd, 'route') : '';
    if (type === 'LINK' && !pageId && !isInternalRoute(route)) throw new InputError('Choose a page, or enter a route inside this application starting with "/".');
    if (parentId) {
      const all = await db.menuItem.findMany({ select: { id: true, parentId: true, type: true } });
      const parent = all.find((x) => x.id === parentId);
      if (!parent || parent.type !== 'SECTION') throw new InputError('The parent must be a menu section.');
      for (let c: number | null = parentId, n = 0; c !== null && n < 20; c = all.find((x) => x.id === c)?.parentId ?? null, n++) if (c === id) throw new InputError('A menu item cannot be placed under itself.');
    }
    const after = {
      type, parentId, titleAz: required(fd, 'titleAz', 'Title (AZ)'), titleEn: required(fd, 'titleEn', 'Title (EN)'), icon: icon(fd), route: route || null, pageId,
      moduleId: idOf(fd, 'moduleId'), sortOrder: int(fd, 'sortOrder', 'Order'), active: flag(fd, 'active'), visible: flag(fd, 'visible'), roles: jsonList(fd, 'roles'),
    };
    if (id) {
      const before = await db.menuItem.findUnique({ where: { id } });
      if (!before) throw new InputError('Menu item not found.');
      await db.menuItem.update({ where: { id }, data: after });
      await audit(user, diffEntries('Menu item', before.titleEn, before, after));
    } else {
      await db.menuItem.create({ data: after });
      await audit(user, { action: 'CREATE', entity: 'Menu item', entityLabel: after.titleEn, newValue: after.route ?? `page ${after.pageId ?? ''}` });
    }
    return done();
  });
}

export async function moveMenuItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const item = await db.menuItem.findUnique({ where: { id: idOf(fd) ?? 0 } });
    if (!item) throw new InputError('Menu item not found.');
    const siblings = await db.menuItem.findMany({ where: { parentId: item.parentId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    const i = siblings.findIndex((s) => s.id === item.id), j = text(fd, 'dir') === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= siblings.length) return done();
    [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
    for (const [n, s] of siblings.entries()) await db.menuItem.update({ where: { id: s.id }, data: { sortOrder: n + 1 } });
    await audit(user, { action: 'UPDATE', entity: 'Menu item', entityLabel: item.titleEn, field: 'sortOrder', oldValue: i + 1, newValue: j + 1 });
    return done();
  });
}

export async function toggleMenuItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const item = await db.menuItem.findUnique({ where: { id: idOf(fd) ?? 0 } });
    if (!item) throw new InputError('Menu item not found.');
    const active = flag(fd, 'active');
    await db.menuItem.update({ where: { id: item.id }, data: { active } });
    await audit(user, diffEntries('Menu item', item.titleEn, item, { active }));
    return done(active ? 'Activated' : 'Deactivated');
  });
}

export async function deleteMenuItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const item = await db.menuItem.findUnique({ where: { id: idOf(fd) ?? 0 }, include: { _count: { select: { children: true } } } });
    if (!item) throw new InputError('Menu item not found.');
    if (item._count.children) throw new RuleError('This section still has items. Move or delete them first.');
    await db.menuItem.delete({ where: { id: item.id } });
    await audit(user, { action: 'DELETE', entity: 'Menu item', entityLabel: item.titleEn, oldValue: item.route });
    return done('Deleted');
  });
}

// ---- pages --------------------------------------------------------------------------------------

export async function savePageAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let createdId = 0;
  const res = await run(async () => {
    const user = await admin();
    const id = idOf(fd);
    const slug = text(fd, 'slug').toLowerCase();
    if (!SLUG.test(slug)) throw new InputError('Route may contain lowercase letters, digits and "-", in up to four parts separated by "/" (for example performance/evaluation).');
    const accessMode = text(fd, 'accessMode');
    if (!(ACCESS_MODES as readonly string[]).includes(accessMode)) throw new InputError('Unknown access mode.');
    const after = {
      slug, titleAz: required(fd, 'titleAz', 'Title (AZ)'), titleEn: required(fd, 'titleEn', 'Title (EN)'), moduleId: idOf(fd, 'moduleId'), accessMode,
      accessRoles: jsonList(fd, 'accessRoles'), accessUsers: JSON.stringify(fd.getAll('accessUsers').map(Number).filter(Number.isInteger)), updatedBy: user.name,
    };
    if (id) {
      const before = await db.page.findUnique({ where: { id } });
      if (!before) throw new InputError('Page not found.');
      await db.page.update({ where: { id }, data: after });
      await audit(user, diffEntries('Page', before.slug, before, { ...after, updatedBy: before.updatedBy }));
    } else {
      createdId = (await db.page.create({ data: after })).id;
      const menuParent = idOf(fd, 'menuParentId');
      if (menuParent) {
        const last = await db.menuItem.aggregate({ where: { parentId: menuParent }, _max: { sortOrder: true } });
        await db.menuItem.create({ data: { parentId: menuParent, type: 'LINK', titleAz: after.titleAz, titleEn: after.titleEn, icon: 'layout', pageId: createdId, sortOrder: (last._max.sortOrder ?? 0) + 1 } });
      }
      await audit(user, { action: 'CREATE', entity: 'Page', entityLabel: slug, newValue: 'DRAFT' });
    }
    return done();
  });
  if (res.ok && createdId) redirect(`/admin/pages/${createdId}`);
  return res;
}

/** Saves the builder's work as the DRAFT of the page. What users see changes only on Publish. */
export async function savePageDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const page = await db.page.findUnique({ where: { id: idOf(fd) ?? 0 } });
    if (!page) throw new InputError('Page not found.');
    const draftConfig = JSON.stringify(sanitizeConfig(raw(fd, 'config')));
    if (draftConfig !== page.draftConfig) {
      await db.page.update({ where: { id: page.id }, data: { draftConfig, updatedBy: user.name } });
      await audit(user, { action: 'UPDATE', entity: 'Page', entityLabel: page.slug, field: 'draft layout', oldValue: `${page.draftConfig.length} chars`, newValue: `${draftConfig.length} chars` });
    }
    return done('Draft saved. Users still see the published version until you publish.');
  });
}

export async function setPageStatusAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const page = await db.page.findUnique({ where: { id: idOf(fd) ?? 0 } });
    if (!page) throw new InputError('Page not found.');
    const status = text(fd, 'status');
    if (!['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(status)) throw new InputError('Unknown status.');
    const publish = status === 'PUBLISHED';
    await db.page.update({ where: { id: page.id }, data: { status, ...(publish ? { config: page.draftConfig, publishedAt: new Date() } : {}), updatedBy: user.name } });
    const entries: AuditEntry[] = [];
    if (page.status !== status) entries.push({ action: publish ? 'PUBLISH' : 'UPDATE', entity: 'Page', entityLabel: page.slug, field: 'status', oldValue: page.status, newValue: status });
    if (publish && page.config !== page.draftConfig) entries.push({ action: 'PUBLISH', entity: 'Page', entityLabel: page.slug, field: 'published layout', oldValue: `${page.config.length} chars`, newValue: `${page.draftConfig.length} chars` });
    await audit(user, entries);
    return done(publish ? 'Published' : status === 'ARCHIVED' ? 'Archived' : 'Unpublished');
  });
}

export async function deletePageAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  const res = await run(async () => {
    const user = await admin();
    const page = await db.page.findUnique({ where: { id: idOf(fd) ?? 0 } });
    if (!page) throw new InputError('Page not found.');
    if (page.publishedAt) throw new RuleError('This page has been published, so it cannot be deleted. Archive it instead.');
    await db.menuItem.deleteMany({ where: { pageId: page.id } });
    await db.page.delete({ where: { id: page.id } });
    await audit(user, { action: 'DELETE', entity: 'Page', entityLabel: page.slug });
    return done('Deleted');
  });
  if (res.ok) redirect('/admin/pages');
  return res;
}

// ---- entities and fields (form builder) -----------------------------------------------------------

export async function saveEntityAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let createdId = 0;
  const res = await run(async () => {
    const user = await admin();
    const id = idOf(fd);
    const after = { nameAz: required(fd, 'nameAz', 'Name (AZ)'), nameEn: required(fd, 'nameEn', 'Name (EN)'), moduleId: idOf(fd, 'moduleId'), workflowId: idOf(fd, 'workflowId'), scopeField: optional(fd, 'scopeField'), titleField: optional(fd, 'titleField'), active: flag(fd, 'active') };
    if (id) {
      const before = await db.entity.findUnique({ where: { id }, include: { fields: true } });
      if (!before) throw new InputError('Entity not found.');
      const scope = before.fields.find((f) => f.code === after.scopeField);
      if (after.scopeField && (!scope || scope.type !== 'lookup' || scope.multiple)) throw new InputError('The scope field must be a single-value lookup to organisational units, positions or another scoped entity.');
      await db.entity.update({ where: { id }, data: after });
      await audit(user, diffEntries('Entity', before.code, before, after));
    } else {
      const c = code(fd, 'code');
      createdId = (await db.entity.create({ data: { ...after, code: c, scopeField: null, titleField: null } })).id;
      await audit(user, { action: 'CREATE', entity: 'Entity', entityLabel: c, newValue: after.nameEn });
    }
    return done();
  });
  if (res.ok && createdId) redirect(`/admin/entities/${createdId}`);
  return res;
}

export async function deleteEntityAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  const res = await run(async () => {
    const user = await admin();
    const e = await db.entity.findUnique({ where: { id: idOf(fd) ?? 0 }, include: { _count: { select: { records: true } } } });
    if (!e) throw new InputError('Entity not found.');
    if (e._count.records) throw new RuleError('This entity has records, so it cannot be deleted. Deactivate it instead.');
    await db.permissionGrant.deleteMany({ where: { resource: entityRes(e.code) } });
    await db.entity.delete({ where: { id: e.id } });
    await audit(user, { action: 'DELETE', entity: 'Entity', entityLabel: e.code });
    return done('Deleted');
  });
  if (res.ok) redirect('/admin/entities');
  return res;
}

export async function saveFieldAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const entity = await db.entity.findUnique({ where: { id: idOf(fd, 'entityId') ?? 0 }, include: { fields: true } });
    if (!entity) throw new InputError('Entity not found.');
    const id = idOf(fd);
    const before = id ? entity.fields.find((f) => f.id === id) : null;
    if (id && !before) throw new InputError('Field not found.');
    const fcode = before?.code ?? code(fd, 'code');
    const type = text(fd, 'type');
    if (!(FIELD_TYPES as readonly string[]).includes(type)) throw new InputError('Unknown field type.');
    const source = type === 'lookup' ? text(fd, 'source') : '';
    if (type === 'lookup') {
      const ok = (LOOKUP_SOURCES as readonly string[]).includes(source) || (source.startsWith('entity:') && !!(await db.entity.findUnique({ where: { code: source.slice(7) } })));
      if (!ok) throw new InputError('Choose the data this lookup takes its values from.');
    }
    const others = entity.fields.filter((f) => f.code !== fcode).map((f) => f.code);
    const formula = type === 'formula' ? raw(fd, 'formula').trim() : null;
    if (type === 'formula') {
      const problems = formulaProblems(formula ?? '', others);
      if (problems.length) throw new InputError(`Formula: ${problems.join('; ')}`);
    }
    const visibleIf = raw(fd, 'visibleIf').trim() || null;
    if (visibleIf) {
      const problems = validate(visibleIf, others);
      if (problems.length) throw new InputError(`Visible if: ${problems.join('; ')}`);
    }
    // options: one per line, "value | label AZ | label EN"
    const options = raw(fd, 'options').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const [value, labelAz, labelEn] = l.split('|').map((x) => x.trim());
      return { value, labelAz: labelAz || value, labelEn: labelEn || labelAz || value };
    });
    if ((type === 'select' || type === 'multiselect') && !options.length) throw new InputError('Enter at least one option.');
    const num = (k: string) => { const v = text(fd, k); if (v !== '' && !Number.isFinite(Number(v))) throw new InputError(`${k}: "${v}" is not a number.`); return v || null; };
    const after = {
      labelAz: required(fd, 'labelAz', 'Label (AZ)'), labelEn: required(fd, 'labelEn', 'Label (EN)'), type, required: flag(fd, 'required'), defaultValue: optional(fd, 'defaultValue'),
      options: JSON.stringify(options), source: source || null, multiple: flag(fd, 'multiple'), formula, min: num('min'), max: num('max'),
      maxLength: text(fd, 'maxLength') ? int(fd, 'maxLength', 'Maximum length') : null, sortOrder: int(fd, 'sortOrder', 'Order'),
      visible: flag(fd, 'visible'), editable: flag(fd, 'editable'), visibleIf, active: flag(fd, 'active'),
    };
    if (before) {
      await db.entityField.update({ where: { id: before.id }, data: after });
      await audit(user, diffEntries(`Field · ${entity.code}`, fcode, before, after));
    } else {
      await db.entityField.create({ data: { ...after, code: fcode, entityId: entity.id } });
      await audit(user, { action: 'CREATE', entity: `Field · ${entity.code}`, entityLabel: fcode, newValue: type });
    }
    return done();
  });
}

export async function deleteFieldAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const f = await db.entityField.findUnique({ where: { id: idOf(fd) ?? 0 }, include: { entity: { include: { fields: true, _count: { select: { records: true } } } } } });
    if (!f) throw new InputError('Field not found.');
    if (f.entity._count.records) throw new RuleError('Records already hold values for this field, so it cannot be deleted. Deactivate it instead.');
    const users = f.entity.fields.filter((x) => x.id !== f.id && ((x.formula && formulaProblems(x.formula, f.entity.fields.filter((y) => y.id !== f.id && y.id !== x.id).map((y) => y.code)).length) || f.entity.scopeField === f.code));
    if (users.length || f.entity.scopeField === f.code) throw new RuleError('This field is used by a formula or as the scope field. Change that first.');
    await db.entityField.delete({ where: { id: f.id } });
    await audit(user, { action: 'DELETE', entity: `Field · ${f.entity.code}`, entityLabel: f.code, oldValue: f.type });
    return done('Deleted');
  });
}

// ---- workflows ----------------------------------------------------------------------------------

export async function saveWorkflowAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const id = idOf(fd);
    const after = { nameAz: required(fd, 'nameAz', 'Name (AZ)'), nameEn: required(fd, 'nameEn', 'Name (EN)') };
    if (id) {
      const before = await db.workflow.findUnique({ where: { id } });
      if (!before) throw new InputError('Workflow not found.');
      await db.workflow.update({ where: { id }, data: after });
      await audit(user, diffEntries('Workflow', before.code, before, after));
    } else {
      const c = code(fd, 'code');
      await db.workflow.create({ data: { ...after, code: c } });
      await audit(user, { action: 'CREATE', entity: 'Workflow', entityLabel: c });
    }
    return done();
  });
}

export async function saveStatusAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const wf = await db.workflow.findUnique({ where: { id: idOf(fd, 'workflowId') ?? 0 } });
    if (!wf) throw new InputError('Workflow not found.');
    const id = idOf(fd);
    const after = { nameAz: required(fd, 'nameAz', 'Name (AZ)'), nameEn: required(fd, 'nameEn', 'Name (EN)'), sortOrder: int(fd, 'sortOrder', 'Order'), isInitial: flag(fd, 'isInitial'), readOnly: flag(fd, 'readOnly') };
    if (after.isInitial) await db.workflowStatus.updateMany({ where: { workflowId: wf.id }, data: { isInitial: false } });
    if (id) {
      const before = await db.workflowStatus.findFirst({ where: { id, workflowId: wf.id } });
      if (!before) throw new InputError('Status not found.');
      await db.workflowStatus.update({ where: { id }, data: after });
      await audit(user, diffEntries(`Workflow status · ${wf.code}`, before.code, before, after));
    } else {
      const c = code(fd, 'code');
      await db.workflowStatus.create({ data: { ...after, code: c, workflowId: wf.id } });
      await audit(user, { action: 'CREATE', entity: `Workflow status · ${wf.code}`, entityLabel: c });
    }
    return done();
  });
}

export async function deleteStatusAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const s = await db.workflowStatus.findUnique({ where: { id: idOf(fd) ?? 0 }, include: { workflow: { include: { entities: true } } } });
    if (!s) throw new InputError('Status not found.');
    const used = await db.entityRecord.count({ where: { status: s.code, entityId: { in: s.workflow.entities.map((e) => e.id) } } });
    if (used) throw new RuleError('Records are in this status, so it cannot be deleted.');
    await db.workflowTransition.deleteMany({ where: { workflowId: s.workflowId, OR: [{ fromCode: s.code }, { toCode: s.code }] } });
    await db.workflowStatus.delete({ where: { id: s.id } });
    await audit(user, { action: 'DELETE', entity: `Workflow status · ${s.workflow.code}`, entityLabel: s.code });
    return done('Deleted');
  });
}

export async function saveTransitionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const wf = await db.workflow.findUnique({ where: { id: idOf(fd, 'workflowId') ?? 0 }, include: { statuses: true } });
    if (!wf) throw new InputError('Workflow not found.');
    const fromCode = text(fd, 'fromCode'), toCode = text(fd, 'toCode');
    if (!wf.statuses.some((s) => s.code === fromCode) || !wf.statuses.some((s) => s.code === toCode) || fromCode === toCode) throw new InputError('Choose two different statuses of this workflow.');
    const after = { fromCode, toCode, roles: jsonList(fd, 'roles'), permission: text(fd, 'permission') === 'APPROVE' ? 'APPROVE' : 'EDIT', commentRequired: flag(fd, 'commentRequired') };
    const id = idOf(fd);
    if (id) {
      const before = await db.workflowTransition.findFirst({ where: { id, workflowId: wf.id } });
      if (!before) throw new InputError('Transition not found.');
      await db.workflowTransition.update({ where: { id }, data: after });
      await audit(user, diffEntries(`Workflow transition · ${wf.code}`, `${fromCode} → ${toCode}`, before, after));
    } else {
      await db.workflowTransition.create({ data: { ...after, workflowId: wf.id } });
      await audit(user, { action: 'CREATE', entity: `Workflow transition · ${wf.code}`, entityLabel: `${fromCode} → ${toCode}`, newValue: `${after.permission} ${after.roles}` });
    }
    return done();
  });
}

export async function deleteTransitionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const t = await db.workflowTransition.findUnique({ where: { id: idOf(fd) ?? 0 }, include: { workflow: true } });
    if (!t) throw new InputError('Transition not found.');
    await db.workflowTransition.delete({ where: { id: t.id } });
    await audit(user, { action: 'DELETE', entity: `Workflow transition · ${t.workflow.code}`, entityLabel: `${t.fromCode} → ${t.toCode}` });
    return done('Deleted');
  });
}

// ---- permissions --------------------------------------------------------------------------------

/** Saves the access matrix of one role or one user. Field names: g|<resource>|<ACTION> = allow | deny | inherit. */
export async function savePermissionsAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const subjectType = text(fd, 'subjectType') === 'USER' ? 'USER' : 'ROLE';
    const subjectKey = required(fd, 'subjectKey', 'Subject');
    const label = subjectType === 'USER' ? (await db.user.findFirst({ where: { id: Number(subjectKey), platformOwner: false, companyId: user.companyId } }))?.email : (await db.role.findUnique({ where: { code: subjectKey } }))?.code;
    if (!label) throw new InputError('Unknown role or user.');
    const byResource = new Map<string, Partial<Record<Action, GrantValue>>>();
    for (const resource of fd.getAll('resource').map(String)) {
      const values: Partial<Record<Action, GrantValue>> = {};
      for (const action of ACTIONS) {
        const v = fd.get(`g|${resource}|${action}`);
        // a tick box sends "allow" or nothing (nothing = not granted); a three-way choice sends allow / deny / inherit
        values[action] = v === 'allow' || v === 'on' ? 'allow' : v === 'deny' ? 'deny' : 'inherit';
      }
      byResource.set(resource, values);
    }
    const entries: AuditEntry[] = [];
    for (const [resource, values] of byResource) {
      for (const [action, old, now] of await setGrants(subjectType, subjectKey, resource, values)) {
        entries.push({ action: 'UPDATE', entity: `Permission · ${subjectType === 'USER' ? 'user' : 'role'}`, entityLabel: label, field: `${resource} ${action}`, oldValue: old, newValue: now });
      }
    }
    await audit(user, entries);
    return done(`Saved (${entries.length} change(s))`.replace('{n}', String(entries.length)));
  });
}

// ---- records of configurable entities -----------------------------------------------------------

async function entityFor(fd: FormData, action: Action) {
  const entity = await loadEntity(text(fd, 'entity'));
  if (!entity || !entity.active || (entity.module && !(await db.module.findUnique({ where: { code: entity.module.code } }))?.active)) throw new InputError('Entity not found.');
  await permit(entityRes(entity.code), action, entity.module?.code);
  return entity;
}

export async function saveRecordAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return wrap(async () => {
    const user = await authorize();
    const id = idOf(fd);
    const entity = await entityFor(fd, id ? 'EDIT' : 'CREATE');
    const [scope, locale] = await Promise.all([getScope(), getLocale()]);
    const input: Input = {};
    for (const f of entity.fields) {
      const values = fd.getAll(`f_${f.code}`).filter((v): v is string => typeof v === 'string');
      input[f.code] = f.type === 'multiselect' || (f.type === 'lookup' && f.multiple) ? values : values[0];
    }
    const files = entity.fields.filter((f) => f.type === 'attachment').map((f) => ({ f, file: fd.get(`f_${f.code}`) })).filter((x): x is { f: typeof x.f; file: File } => x.file instanceof File && x.file.size > 0);
    for (const { file } of files) checkAttachment(file.name, file.size);
    let recordId: number;
    if (id) {
      const { before, after } = await updateRecord(entity, id, input, scope, locale);
      recordId = id;
      await audit(user, diffEntries(`Record · ${entity.code}`, `#${id}`, before.data as Record<string, unknown>, after.data as Record<string, unknown>));
    } else {
      const rec = await createRecord(entity, input, scope, locale, user.name);
      recordId = rec.id;
      await audit(user, { action: 'CREATE', entity: `Record · ${entity.code}`, entityLabel: `#${rec.id}`, newValue: JSON.stringify(rec.data).slice(0, 300) });
    }
    for (const { f, file } of files) {
      await db.attachment.deleteMany({ where: { recordId, fieldCode: f.code } });
      await db.attachment.create({ data: { recordId, fieldCode: f.code, name: file.name.slice(0, 200), mime: file.type || 'application/octet-stream', size: file.size, data: Buffer.from(await file.arrayBuffer()).toString('base64') } });
      await audit(user, { action: 'UPDATE', entity: `Record · ${entity.code}`, entityLabel: `#${recordId}`, field: f.code, newValue: `${file.name} (${Math.ceil(file.size / 1024)} KB)` });
    }
    return done();
  });
}

export async function deleteRecordAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return wrap(async () => {
    const user = await authorize();
    const entity = await entityFor(fd, 'DELETE');
    const before = await deleteRecord(entity, idOf(fd) ?? 0, await getScope());
    await audit(user, { action: 'DELETE', entity: `Record · ${entity.code}`, entityLabel: `#${before.id}`, oldValue: JSON.stringify(before.data).slice(0, 300) });
    return done('Deleted');
  });
}

export async function transitionRecordAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return wrap(async () => {
    const user = await authorize();
    const entity = await entityFor(fd, 'VIEW');
    const [edit, approve] = await Promise.all([allowed(entityRes(entity.code), 'EDIT', entity.module?.code), allowed(entityRes(entity.code), 'APPROVE', entity.module?.code)]);
    const comment = text(fd, 'comment');
    const id = idOf(fd) ?? 0;
    const res = await transitionRecord(entity, id, text(fd, 'to'), comment, await getScope(), user.roleCode, user.role === 'ADMIN', (p) => (p === 'APPROVE' ? approve : edit));
    await audit(user, { action: 'STATUS', entity: `Record · ${entity.code}`, entityLabel: `#${id}`, field: 'status', oldValue: res.from, newValue: comment ? `${res.to} — ${comment}` : res.to });
    return done();
  });
}
