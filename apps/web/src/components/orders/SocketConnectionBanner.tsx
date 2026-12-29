'use client';

import Link from 'next/link';
import { RefreshCw, WifiOff } from 'lucide-react';
import { useSocketContext } from '@/components/providers/SocketProvider';

interface SocketConnectionBannerProps {
  recovering?: boolean;
  snapshotRecoveryFailed?: boolean;
  needsAllowedActionsRefresh?: boolean;
  onManualRefresh?: () => void;
}

export function SocketConnectionBanner({
  recovering = false,
  snapshotRecoveryFailed = false,
  needsAllowedActionsRefresh = false,
  onManualRefresh,
}: SocketConnectionBannerProps) {
  const { isRealtimeEligible, connectionState, errorMessage, revocationReason, reconnect } =
    useSocketContext();

  if (!isRealtimeEligible) {
    return null;
  }

  const effectiveState = snapshotRecoveryFailed ? 'recovery_failed' : connectionState;

  const dotClass =
    effectiveState === 'connected'
      ? 'bg-[#075E46]'
      : effectiveState === 'connecting' || recovering
        ? 'bg-[#8A4A00]'
        : 'bg-[#B42318]';

  const label = (() => {
    if (snapshotRecoveryFailed) {
      return 'Could not synchronize missed order updates from the server. Refresh manually.';
    }
    if (recovering) {
      return 'Restoring authoritative order state...';
    }
    switch (effectiveState) {
      case 'connected':
        return needsAllowedActionsRefresh
          ? 'Live status updated · Refresh to reload full action permissions.'
          : 'Live order updates connected';
      case 'connecting':
        return 'Connecting live order updates...';
      case 'disconnected':
        return 'Live updates offline · Reconnecting automatically. Manual refresh remains available.';
      case 'recovery_failed':
        return errorMessage ?? 'Live updates paused · Refresh manually or sign in again.';
    }
  })();

  const containerBorder =
    effectiveState === 'recovery_failed'
      ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
      : effectiveState === 'disconnected'
        ? 'border-[#F2D3A4] bg-[#FFFBEB] text-[#7A4300]'
        : 'border-[#D8E4DE] bg-white text-[#142B26]';

  return (
    <div
      role="status"
      data-testid="socket-connection-status"
      data-connection-state={effectiveState}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${containerBorder}`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {effectiveState === 'disconnected' || effectiveState === 'recovery_failed' ? (
          <WifiOff aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
        )}
        <span className="font-medium">{label}</span>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {revocationReason ? (
          <Link
            href="/login"
            className="inline-flex min-h-[36px] shrink-0 items-center whitespace-nowrap rounded-lg border border-[#F3C5C1] bg-white px-3 font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
          >
            Sign in
          </Link>
        ) : effectiveState === 'disconnected' || effectiveState === 'recovery_failed' ? (
          <button
            type="button"
            onClick={reconnect}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-3 font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Retry live link</span>
          </button>
        ) : null}

        {onManualRefresh && (needsAllowedActionsRefresh || snapshotRecoveryFailed) ? (
          <button
            type="button"
            onClick={onManualRefresh}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-3 font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Refresh now</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
