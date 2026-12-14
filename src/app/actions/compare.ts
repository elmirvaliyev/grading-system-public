'use server';

import { authorize, ORG_WIDE, permit } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { runComparison, type CompareData } from '@/server/compare';
import { run, type ActionResult } from './helpers';

export type { CompareData, ScenarioResult } from '@/server/compare';

/** Model comparison under assumptions for an indicator without data. Read-only: nothing is saved. */
export async function compareModelsAction(_: ActionResult<CompareData>, fd: FormData): Promise<ActionResult<CompareData>> {
  return run(async () => {
    const user = await authorize(...ORG_WIDE);
    await permit(moduleRes('grading'), 'VIEW');
    return { ok: 'Simulation complete — nothing was saved', data: await runComparison(fd, user.role) };
  });
}