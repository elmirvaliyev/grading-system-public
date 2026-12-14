'use server';

import { revalidatePath } from 'next/cache';
import { authorize } from '@/server/auth';
import { resetBranding, saveBranding } from '@/server/branding';
import { COLOR_KEYS } from '@/lib/color';
import { flag, run, text, type ActionResult } from './helpers';

/** Only administrators may change the branding; the role is checked here, on the server. */
export async function saveBrandingAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN');
    const upload = async (key: string) => {
      const file = fd.get(key);
      return file instanceof File && file.size > 0 ? { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) } : null;
    };
    const tone = text(fd, 'logoTone');
    await saveBranding({
      colors: Object.fromEntries(COLOR_KEYS.map((k) => [k, text(fd, k)])), logo: await upload('logo'), removeLogo: flag(fd, 'removeLogo'),
      variants: { light: { file: await upload('logoLight'), remove: flag(fd, 'removeLogoLight') }, dark: { file: await upload('logoDark'), remove: flag(fd, 'removeLogoDark') } },
      logoTone: tone === 'light' || tone === 'dark' ? tone : undefined,
    }, user);
    revalidatePath('/', 'layout');
    return 'Branding saved';
  });
}

export async function resetBrandingAction(_: ActionResult): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN');
    await resetBranding(user);
    revalidatePath('/', 'layout');
    return 'Branding reset to the default theme';
  });
}
