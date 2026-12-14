import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { az } from '@/i18n/az';
import { localized, makeT, makeTm } from '@/i18n/core';
import { scanKeys } from '@/i18n/scan';
import { DYNAMIC_KEYS } from '@/i18n/dynamic-keys';

describe('translations', () => {
  it('every UI text used in the code has an Azerbaijani translation', () => {
    const keys = scanKeys(path.resolve(__dirname, '../src'));
    for (const k of DYNAMIC_KEYS) keys.set(k, 'dynamic-keys.ts');
    const missing = [...keys].filter(([k]) => !(k in az)).map(([k, file]) => `${file}: ${k}`);
    expect(missing).toEqual([]);
    expect(keys.size).toBeGreaterThan(500);
  });

  it('placeholders survive translation', () => {
    for (const [key, value] of Object.entries(az)) {
      const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(names(value), key).toEqual(names(key));
    }
  });

  it('English is the key itself; Azerbaijani is looked up and filled', () => {
    const en = makeT('en', az), t = makeT('az', az);
    expect(en('Positions')).toBe('Positions');
    expect(t('Positions')).toBe('Vəzifələr');
    expect(en('{n} employees', { n: 5 })).toBe('5 employees');
    expect(t('{n} employees', { n: 5 })).toBe('5 işçi');
    expect(t('A text nobody translated')).toBe('A text nobody translated');
  });

  it('server messages produced in English are translated, including their parts', () => {
    const tm = makeTm('az', az);
    expect(tm('Position not found.')).toBe('Vəzifə tapılmadı.');
    expect(tm('Weight: "abc" is not a number.')).toBe('Çəki: "abc" ədəd deyil.');
    expect(tm('Saved. Score 51.77, grade 12.')).toBe('Yadda saxlanıldı. Bal 51.77, dərəcə 12.');
    expect(tm('"Current Excel Model" is active and read-only. Create a draft copy to change its rules.'))
      .toBe('"Current Excel Model" aktivdir və yalnız oxunur. Qaydalarını dəyişmək üçün qaralama nüsxə yaradın.');
    expect(tm('Unknown name "b"; Function EVAL is not allowed')).toBe('Naməlum ad "b"; EVAL funksiyasına icazə verilmir');
    expect(tm('Something the dictionary does not know')).toBe('Something the dictionary does not know');
    expect(makeTm('en', az)('Position not found.')).toBe('Position not found.');
  });

  it('10 · the Structure Manager role and the branding screen exist in both languages', async () => {
    const t = makeT('az', az);
    const expected: Record<string, string> = {
      'Branding': 'Brendinq', 'Appearance': 'Görünüş', 'Logo': 'Loqo', 'Upload logo': 'Loqo yüklə', 'Remove logo': 'Loqonu sil',
      'Primary color': 'Əsas rəng', 'Secondary color': 'İkinci rəng', 'Accent color': 'Vurğu rəngi', 'Background': 'Fon', 'Sidebar': 'Yan panel',
      'Header': 'Başlıq', 'Reset to default': 'Standarta qaytar', 'Preview': 'Ön baxış', 'Save changes': 'Dəyişiklikləri yadda saxla',
      'Access scope:': 'Giriş əhatəsi:', 'Assigned organisational unit': 'Təyin edilmiş struktur vahidi', 'Include child units': 'Alt struktur vahidləri daxil olsun',
    };
    for (const [en, azText] of Object.entries(expected)) expect(t(en), en).toBe(azText);
    const { SYSTEM_ROLES } = await import('@/server/i18n-labels');
    expect(SYSTEM_ROLES.find((r) => r.code === 'STRUCTURE_MANAGER')).toMatchObject({ nameEn: 'Structure Manager', nameAz: 'Struktur rəhbəri', permission: 'STRUCTURE' });
  });

  it('admin-managed labels use the field of the selected language and fall back to the canonical name', () => {
    const factor = { name: 'Cavabdehlik', nameAz: null, nameEn: 'Responsibility' };
    expect(localized(factor, 'en')).toBe('Responsibility');
    expect(localized(factor, 'az')).toBe('Cavabdehlik');
    const param = { name: 'Inflation', nameAz: 'İnflyasiya', nameEn: null };
    expect(localized(param, 'az')).toBe('İnflyasiya');
    expect(localized(param, 'en')).toBe('Inflation');
    expect(localized({ label: 'Maddi ', labelEn: 'Material' }, 'en')).toBe('Material');
  });
});
