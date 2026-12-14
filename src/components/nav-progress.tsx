'use client';

// A thin bar at the top while a link inside the application is loading its page. It only shows that the click was
// taken; it makes nothing faster. Not a loading.tsx on purpose: a Suspense boundary around the pages would turn
// their notFound()/redirect() into a streamed page with status 200 instead of 404/307.

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

export function NavProgress() {
  const pathname = usePathname();
  const search = useSearchParams();
  const [pending, setPending] = useState(false);
  useEffect(() => { setPending(false); }, [pathname, search]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target || a.hasAttribute('download')) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      setPending(true);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  if (!pending) return null;
  return <div className="nav-progress" role="progressbar" aria-label="Loading" data-nav-pending />;
}
