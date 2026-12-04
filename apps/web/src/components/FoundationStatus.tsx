'use client';

import { useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

interface HealthCheckState {
  state: 'idle' | 'checking' | 'connected' | 'unavailable';
  detail: string;
}

export function FoundationStatus() {
  const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(
    /\/+$/,
    ''
  );
  const [probe, setProbe] = useState<HealthCheckState>({
    state: 'idle',
    detail: 'Run a live check against /api/v1/health when the API server is active.',
  });

  const handleCheck = async () => {
    setProbe({ state: 'checking', detail: 'Checking API & database readiness...' });
    try {
      const apiResponse = await fetch(`${apiUrl}/api/v1/health`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!apiResponse.ok) {
        setProbe({
          state: 'unavailable',
          detail: `API responded with HTTP ${apiResponse.status}.`,
        });
        return;
      }

      const dbResponse = await fetch(`${apiUrl}/api/v1/health/database`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });

      if (dbResponse.ok) {
        const dbData = (await dbResponse.json()) as { latencyMs?: number };
        setProbe({
          state: 'connected',
          detail: `API healthy · Neon PostgreSQL connected (${dbData.latencyMs ?? 0} ms).`,
        });
      } else {
        setProbe({
          state: 'unavailable',
          detail: 'API healthy · Database unavailable (configure DATABASE_URL to connect).',
        });
      }
    } catch {
      setProbe({
        state: 'unavailable',
        detail: `Unable to reach API at ${apiUrl}. Start @nexora/api to test live probes.`,
      });
    }
  };

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              probe.state === 'connected'
                ? 'teal'
                : probe.state === 'unavailable'
                  ? 'sand'
                  : 'outline'
            }
          >
            {probe.state === 'idle' && 'Standby'}
            {probe.state === 'checking' && 'Probing'}
            {probe.state === 'connected' && 'Live'}
            {probe.state === 'unavailable' && 'Offline / Degraded'}
          </Badge>
          <span className="font-mono text-xs text-[var(--nexora-fg-muted)]">
            {apiUrl}/api/v1/health
          </span>
        </div>
        <p className="text-sm text-[var(--nexora-fg-muted)]">{probe.detail}</p>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={handleCheck}
        disabled={probe.state === 'checking'}
      >
        {probe.state === 'checking' ? 'Checking...' : 'Check API Health'}
      </Button>
    </div>
  );
}
