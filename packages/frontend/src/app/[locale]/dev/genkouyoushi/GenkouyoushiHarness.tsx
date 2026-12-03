'use client';

import { useEffect, useState } from 'react';
import { Genkouyoushi } from '@/components/features/Genkouyoushi';
import { getTrace, setTraceForced } from '@/components/features/Genkouyoushi/debugUtils';

/**
 * controlled な Genkouyoushi を 1 枚だけ置き、確定本文（親 state）と onChange 履歴を
 * data-testid で露出する。トレースは常時記録し `window.__genkouyoushiTrace()` で読める。
 */
export function GenkouyoushiHarness({ initialValue }: { initialValue: string }) {
  const [text, setText] = useState(initialValue);
  const [changes, setChanges] = useState<string[]>([]);

  useEffect(() => {
    setTraceForced(true);
    (window as Window & { __genkouyoushiTrace?: typeof getTrace }).__genkouyoushiTrace = getTrace;
    return () => setTraceForced(false);
  }, []);

  return (
    <main style={{ background: '#ffffff', padding: 24 }}>
      <Genkouyoushi
        size="medium"
        value={text}
        onChange={(next) => {
          setText(next);
          setChanges((prev) => [...prev, next]);
        }}
        textareaProps={{ 'aria-label': 'genkouyoushi-harness' }}
      />
      <pre data-testid="manual">{JSON.stringify(text)}</pre>
      <pre data-testid="changes">{JSON.stringify(changes)}</pre>
    </main>
  );
}
