/** "18 / 20 · 90%" with a bar; amber when nearly full, red when full. */
export function UsageBar({ active, licensed }: { active: number; licensed: number }) {
  const percent = licensed ? Math.min(100, Math.round((active / licensed) * 100)) : 0;
  const color = active >= licensed ? '#b91c1c' : percent >= 80 ? '#b45309' : '#15803d';
  return (
    <div className="min-w-[9rem]" data-usage>
      <div className="flex justify-between text-xs tabular-nums text-slate-600"><span>{active} / {licensed}</span><span>{percent}%</span></div>
      <div className="mt-1 h-1.5 rounded-full bg-slate-200"><div className="h-1.5 rounded-full" style={{ width: `${percent}%`, background: color }} /></div>
    </div>
  );
}
