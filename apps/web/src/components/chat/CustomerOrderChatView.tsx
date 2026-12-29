'use client';

import { ArrowLeft, MessageSquare, Navigation } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import type {
  ChatHistoryResponseDto,
  ChatThreadSummaryDto,
  OrderStatus,
} from '@quickcart/contracts';
import { AssignmentChatPanel } from '@/components/chat/AssignmentChatPanel';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { formatOrderStatusLabel } from '@/lib/client/store-format';

interface CustomerOrderChatViewProps {
  orderId: string;
  orderNumber: string;
  orderStatus: OrderStatus;
  initialThreads: ChatThreadSummaryDto[];
  initialSelectedAssignmentId: string | null;
  initialHistory: ChatHistoryResponseDto | null;
}

export function CustomerOrderChatView({
  orderId,
  orderNumber,
  orderStatus,
  initialThreads,
  initialSelectedAssignmentId,
  initialHistory,
}: CustomerOrderChatViewProps) {
  const [threads, setThreads] = useState<ChatThreadSummaryDto[]>(initialThreads);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(
    initialSelectedAssignmentId,
  );
  const [activeHistory, setActiveHistory] = useState<ChatHistoryResponseDto | null>(initialHistory);
  const [switchingThread, setSwitchingThread] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const handleSelectThread = async (assignmentId: string): Promise<void> => {
    if (assignmentId === selectedAssignmentId || switchingThread) {
      return;
    }
    setSwitchingThread(true);
    setSwitchError(null);
    try {
      const response = await apiFetch<ChatHistoryResponseDto>(
        `/api/chat/${encodeURIComponent(assignmentId)}?limit=20`,
      );
      setSelectedAssignmentId(assignmentId);
      setActiveHistory(response.data);
    } catch (error: unknown) {
      setSwitchError(
        error instanceof ApiRequestError
          ? error.message
          : 'Unable to load the selected conversation thread.',
      );
    } finally {
      setSwitchingThread(false);
    }
  };

  const handleThreadSummaryChange = useCallback((updated: ChatThreadSummaryDto) => {
    setThreads((prev) =>
      prev.map((thread) => (thread.assignmentId === updated.assignmentId ? updated : thread)),
    );
  }, []);

  const canTrack =
    orderStatus === 'Assigned' ||
    orderStatus === 'PickedUp' ||
    orderStatus === 'OutForDelivery' ||
    orderStatus === 'DeliveryFailed' ||
    orderStatus === 'Delivered';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#3C5750]">
            <span>Delivery Chat · C12</span>
            <span>·</span>
            <span className="font-semibold text-[#142B26]">
              {formatOrderStatusLabel(orderStatus)}
            </span>
          </div>
          <h1 className="qc-tabular text-2xl font-semibold tracking-tight text-[#142B26]">
            {orderNumber} — Courier conversation
          </h1>
          <p className="text-sm text-[#3C5750]">
            Private real-time chat scoped strictly to your delivery assignment. Reassigned couriers
            immediately lose access while your historical conversation stays preserved.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/orders/${encodeURIComponent(orderId)}`}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Order receipt</span>
          </Link>
          {canTrack ? (
            <Link
              href={`/orders/${encodeURIComponent(orderId)}/tracking`}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
            >
              <Navigation aria-hidden="true" className="h-4 w-4" />
              <span>Live tracking</span>
            </Link>
          ) : null}
        </div>
      </div>

      <SocketConnectionBanner />

      {threads.length === 0 || !selectedAssignmentId || !activeHistory ? (
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <MessageSquare aria-hidden="true" className="mx-auto h-8 w-8 text-[#3C5750]" />
          <h2 className="mt-3 text-base font-semibold text-[#142B26]">No courier assigned yet</h2>
          <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-[#3C5750]">
            Real-time chat unlocks automatically once a delivery courier claims an assignment for{' '}
            <span className="font-semibold text-[#142B26]">{orderNumber}</span>.
          </p>
        </section>
      ) : (
        <div className="space-y-4">
          {threads.length > 1 ? (
            <section
              aria-label="Delivery attempt conversations"
              className="rounded-xl border border-[#D8E4DE] bg-white p-3.5"
            >
              <p className="mb-2 text-xs font-semibold text-[#142B26]">
                Delivery attempts ({threads.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {threads.map((thread) => {
                  const selected = thread.assignmentId === selectedAssignmentId;
                  return (
                    <button
                      key={thread.assignmentId}
                      type="button"
                      disabled={switchingThread}
                      onClick={() => void handleSelectThread(thread.assignmentId)}
                      aria-pressed={selected}
                      className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 text-xs font-semibold transition-colors ${
                        selected
                          ? 'border-[#075E46] bg-[#075E46] text-white'
                          : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26] hover:border-[#075E46]'
                      }`}
                    >
                      <span className="qc-tabular">Attempt #{thread.attemptNumber}</span>
                      <span className="opacity-85">· {thread.counterpartyName ?? 'Courier'}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          selected
                            ? 'bg-white/20 text-white'
                            : thread.canSend
                              ? 'bg-[#EBF5F0] text-[#075E46]'
                              : 'bg-[#EFF4F1] text-[#3C5750]'
                        }`}
                      >
                        {thread.canSend ? 'Active' : 'Read-only'}
                      </span>
                      {thread.unreadCount > 0 ? (
                        <span className="qc-tabular rounded-full bg-[#B42318] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          {thread.unreadCount} unread
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              {switchError ? (
                <p role="alert" className="mt-2 text-xs font-medium text-[#B42318]">
                  {switchError}
                </p>
              ) : null}
            </section>
          ) : null}

          <AssignmentChatPanel
            key={selectedAssignmentId}
            assignmentId={selectedAssignmentId}
            orderId={orderId}
            role="customer"
            initialHistory={activeHistory}
            autoJoinRoom
            onThreadSummaryChange={handleThreadSummaryChange}
          />
        </div>
      )}
    </div>
  );
}
