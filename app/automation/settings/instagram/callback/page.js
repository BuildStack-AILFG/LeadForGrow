'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { authFetch } from '@/lib/apiClient';
import { InstagramIcon } from '@/app/automation/components/chat/BrandIcons';

/** Instagram sends people back here after they approve access (?code=…&state=…, or ?error=… when they cancel). */
export default function InstagramCallbackPage() {
  return (
    <Suspense fallback={null}>
      <Finish />
    </Suspense>
  );
}

function Finish() {
  const params = useSearchParams();
  const router = useRouter();
  const [error, setError] = useState(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // the code is single-use: never submit it twice (strict-mode double effects)
    started.current = true;
    if (params.get('error')) {
      setError(params.get('error_description') || 'Instagram login was cancelled.');
      return;
    }
    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) {
      setError('This page needs the code Instagram sends back after you approve access. Start again from Settings → Instagram.');
      return;
    }
    authFetch('/api/business/settings/instagram-oauth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, state }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (!d.success) throw new Error(d.error || "Couldn't finish connecting Instagram.");
        toast.success(`@${d.data.username} connected`);
        (d.data.warnings || []).forEach((w) => toast(w, { duration: 9000 }));
        router.replace('/automation/settings/instagram');
      })
      .catch((e) => setError(e.message));
  }, [params, router]);

  return (
    <div className="max-w-md mx-auto mt-16 p-8 text-center bg-canvas dark:bg-slate-900 border border-line dark:border-slate-800 rounded-lg">
      <div className="mx-auto mb-4 w-12 h-12 rounded-full bg-subtle dark:bg-slate-800 flex items-center justify-center">
        <InstagramIcon colored className="w-6 h-6" />
      </div>
      {error ? (
        <>
          <p className="flex items-start gap-2 text-left text-sm text-danger dark:text-red-400">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {error}
          </p>
          <Link href="/automation/settings/instagram" className="inline-block mt-5 px-4 py-2 text-sm font-medium bg-accent text-white rounded-md hover:bg-accent-hover">
            Back to Instagram settings
          </Link>
        </>
      ) : (
        <p className="flex items-center justify-center gap-2 text-sm font-medium text-fg dark:text-slate-100">
          <RefreshCw className="w-4 h-4 animate-spin" /> Connecting your Instagram account…
        </p>
      )}
    </div>
  );
}
