'use client';

import {
  AlertTriangle,
  ArrowUpCircle,
  Check,
  CheckCheck,
  Lock,
  MessageSquare,
  RefreshCw,
  Send,
} from 'lucide-react';
import { useSession } from 'next-auth/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  CHAT_MAX_TEXT_LENGTH,
  type ChatHistoryResponseDto,
  type ChatMessageDto,
  type ChatThreadSummaryDto,
} from '@quickcart/contracts';
import { useSocketContext } from '@/components/providers/SocketProvider';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import {
  createChatClientMessageId,
  encodeClientAfterCursor,
  findLatestIncomingChatMessage,
  isOwnChatMessageReadByCounterparty,
  normalizeComposerText,
  sortAndDedupeChatMessages,
} from '@/lib/client/chat-helpers';
import { formatOrderTimestamp } from '@/lib/client/store-format';

interface OptimisticOutboundMessage {
  clientMessageId: string;
  text: string;
  createdAt: string;
  status: 'sending' | 'failed';
  errorMessage?: string;
}

interface AssignmentChatPanelProps {
  assignmentId: string;
  orderId: string;
  role: 'customer' | 'delivery';
  initialHistory?: ChatHistoryResponseDto;
  autoJoinRoom?: boolean;
  onThreadSummaryChange?: (summary: ChatThreadSummaryDto) => void;
  onAccessLost?: (reason: string) => void;
}

export function AssignmentChatPanel({
  assignmentId,
  orderId,
  role,
  initialHistory,
  autoJoinRoom = true,
  onThreadSummaryChange,
  onAccessLost,
}: AssignmentChatPanelProps) {
  const { data: session } = useSession();
  const viewerUserId = session?.user?.id ?? '';

  const {
    connectionState,
    recoveryEpoch,
    joinOrderRoom,
    sendChatMessage,
    subscribeChatMessages,
    subscribeChatReadUpdated,
    subscribeAssignmentRevoked,
    subscribeAssignmentAccessRevoked,
    subscribeOrderEvents,
    subscribePrincipalReset,
  } = useSocketContext();

  const [summary, setSummary] = useState<ChatThreadSummaryDto | null>(() =>
    initialHistory ? extractSummary(initialHistory) : null,
  );
  const [messages, setMessages] = useState<ChatMessageDto[]>(() => initialHistory?.items ?? []);
  const [nextBeforeCursor, setNextBeforeCursor] = useState<string | null>(
    () => initialHistory?.nextBeforeCursor ?? null,
  );
  const [optimisticMessages, setOptimisticMessages] = useState<OptimisticOutboundMessage[]>([]);
  const [draftText, setDraftText] = useState('');
  const [loadingInitial, setLoadingInitial] = useState(!initialHistory);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const lastMarkedReadRef = useRef<string | null>(initialHistory?.lastReadMessageId ?? null);
  const readInFlightRef = useRef<boolean>(false);
  const latestConfirmedMessageRef = useRef<ChatMessageDto | null>(
    initialHistory && initialHistory.items.length > 0
      ? initialHistory.items[initialHistory.items.length - 1]!
      : null,
  );
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const scrollRestoreRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
  const shouldStickToBottomRef = useRef<boolean>(Boolean(initialHistory));
  const activeAssignmentRef = useRef<string>(assignmentId);

  useEffect(() => {
    activeAssignmentRef.current = assignmentId;
  }, [assignmentId]);

  useEffect(() => {
    latestConfirmedMessageRef.current = messages.length > 0 ? messages[messages.length - 1]! : null;
  }, [messages]);

  useLayoutEffect(() => {
    const container = messageListRef.current;
    if (!container) {
      return;
    }
    if (scrollRestoreRef.current) {
      const { prevScrollHeight, prevScrollTop } = scrollRestoreRef.current;
      scrollRestoreRef.current = null;
      const heightDelta = container.scrollHeight - prevScrollHeight;
      container.scrollTop = Math.max(0, prevScrollTop + heightDelta);
      return;
    }
    if (shouldStickToBottomRef.current) {
      shouldStickToBottomRef.current = false;
      container.scrollTop = container.scrollHeight;
    }
  }, [messages.length, optimisticMessages.length]);

  const isNearListBottom = (): boolean => {
    const container = messageListRef.current;
    if (!container) {
      return true;
    }
    return container.scrollHeight - container.scrollTop - container.clientHeight <= 80;
  };

  const applySummaryUpdate = useCallback(
    (next: ChatThreadSummaryDto) => {
      setSummary(next);
      onThreadSummaryChange?.(next);
    },
    [onThreadSummaryChange],
  );

  const fetchFullOrCatchUp = useCallback(
    async (mode: 'initial' | 'reconnect'): Promise<void> => {
      if (mode === 'initial') {
        setLoadingInitial(true);
      }
      setLoadError(null);

      try {
        const latest = latestConfirmedMessageRef.current;
        const afterCursor =
          mode === 'reconnect' && latest
            ? encodeClientAfterCursor(latest.createdAt, latest.id)
            : null;

        const baseUrl = `/api/chat/${encodeURIComponent(assignmentId)}`;
        const url = afterCursor
          ? `${baseUrl}?after=${encodeURIComponent(afterCursor)}&limit=50`
          : `${baseUrl}?limit=20`;

        const targetAssignmentId = assignmentId;
        const response = await apiFetch<ChatHistoryResponseDto>(url);
        if (activeAssignmentRef.current !== targetAssignmentId) {
          return;
        }
        const data = response.data;
        const updatedSummary = extractSummary(data);

        applySummaryUpdate(updatedSummary);

        if (afterCursor) {
          let collected = data.items;
          let cursorLoop = data.nextAfterCursor;
          let safetyLoops = 0;
          while (cursorLoop && safetyLoops < 5) {
            safetyLoops += 1;
            const nextPage = await apiFetch<ChatHistoryResponseDto>(
              `${baseUrl}?after=${encodeURIComponent(cursorLoop)}&limit=50`,
            );
            if (activeAssignmentRef.current !== targetAssignmentId) {
              return;
            }
            if (nextPage.data.items.length === 0) {
              break;
            }
            collected = [...collected, ...nextPage.data.items];
            cursorLoop = nextPage.data.nextAfterCursor;
            applySummaryUpdate(extractSummary(nextPage.data));
          }
          if (collected.length > 0) {
            if (isNearListBottom()) {
              shouldStickToBottomRef.current = true;
            }
            setMessages((prev) => sortAndDedupeChatMessages(prev, collected));
            const deliveredClientIds = new Set(collected.map((item) => item.clientMessageId));
            setOptimisticMessages((prev) =>
              prev.filter((item) => !deliveredClientIds.has(item.clientMessageId)),
            );
          }
        } else {
          shouldStickToBottomRef.current = true;
          setMessages((prev) => sortAndDedupeChatMessages(prev, data.items));
          setNextBeforeCursor(data.nextBeforeCursor);
          const deliveredClientIds = new Set(data.items.map((item) => item.clientMessageId));
          setOptimisticMessages((prev) =>
            prev.filter((item) => !deliveredClientIds.has(item.clientMessageId)),
          );
        }

        if (data.lastReadMessageId) {
          lastMarkedReadRef.current = data.lastReadMessageId;
        }
      } catch (error: unknown) {
        if (error instanceof ApiRequestError) {
          if (error.code === 'FORBIDDEN' || error.code === 'ASSIGNMENT_NOT_FOUND') {
            setSummary((prev) =>
              prev
                ? {
                    ...prev,
                    canSend: false,
                    readOnlyReason: error.message,
                  }
                : null,
            );
            onAccessLost?.(error.message);
          }
          setLoadError(error.message);
        } else {
          setLoadError('Unable to load chat messages right now.');
        }
      } finally {
        if (mode === 'initial') {
          setLoadingInitial(false);
        }
      }
    },
    [applySummaryUpdate, assignmentId, onAccessLost],
  );

  // Initial load when panel mounts without server-preloaded history (e.g., D03 courier workspace)
  useEffect(() => {
    if (initialHistory) {
      return;
    }
    void fetchFullOrCatchUp('initial');
  }, [fetchFullOrCatchUp, initialHistory]);

  // Join scoped assignment room for live pushes unless parent workspace handles it (e.g., D03)
  useEffect(() => {
    if (!autoJoinRoom || connectionState !== 'connected' || !summary?.canSend) {
      return;
    }
    let cancelled = false;
    void joinOrderRoom({ orderId, assignmentId }).then((res) => {
      if (cancelled) {
        return;
      }
      if (res.ok && res.canSend === false) {
        setSummary((prev) =>
          prev
            ? {
                ...prev,
                canSend: false,
                readOnlyReason:
                  prev.readOnlyReason ?? 'Live messaging is now read-only for this assignment.',
              }
            : prev,
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [assignmentId, autoJoinRoom, connectionState, joinOrderRoom, orderId, summary?.canSend]);

  // Recover missed messages & authoritative lock/read state after Socket reconnect
  useEffect(() => {
    if (recoveryEpoch <= 0) {
      return;
    }
    void fetchFullOrCatchUp('reconnect');
  }, [fetchFullOrCatchUp, recoveryEpoch]);

  // Subscribe to real-time message pushes, read receipt updates, revocation, and principal reset
  useEffect(() => {
    const unsubMsg = subscribeChatMessages((incoming) => {
      if (incoming.assignmentId !== assignmentId) {
        return;
      }
      if (isNearListBottom()) {
        shouldStickToBottomRef.current = true;
      }
      setMessages((prev) => sortAndDedupeChatMessages(prev, [incoming]));
      setOptimisticMessages((prev) =>
        prev.filter((item) => item.clientMessageId !== incoming.clientMessageId),
      );
    });

    const unsubRead = subscribeChatReadUpdated((event) => {
      if (event.assignmentId !== assignmentId) {
        return;
      }
      setSummary((prev) => {
        if (!prev) {
          return prev;
        }
        const isSelfEvent = viewerUserId.length > 0 && event.userId === viewerUserId;
        if (isSelfEvent) {
          const updated: ChatThreadSummaryDto = {
            ...prev,
            lastReadMessageId: event.lastReadMessageId,
            lastReadMessageAt: event.readAt,
          };
          onThreadSummaryChange?.(updated);
          return updated;
        }
        const updated: ChatThreadSummaryDto = {
          ...prev,
          counterpartyLastReadMessageId: event.lastReadMessageId,
          counterpartyLastReadAt: event.readAt,
        };
        onThreadSummaryChange?.(updated);
        return updated;
      });
    });

    const unsubRevoked = subscribeAssignmentRevoked((event) => {
      if (event.assignmentId !== assignmentId) {
        return;
      }
      if (role === 'delivery') {
        setMessages([]);
        setOptimisticMessages([]);
        setDraftText('');
        onAccessLost?.('Assignment was revoked. Conversation access cleared.');
      } else {
        setSummary((prev) => {
          if (!prev) {
            return prev;
          }
          const updated: ChatThreadSummaryDto = {
            ...prev,
            canSend: false,
            readOnlyReason:
              'This courier assignment was revoked before pickup and is preserved read-only.',
          };
          onThreadSummaryChange?.(updated);
          return updated;
        });
      }
    });

    const unsubAccessRevoked = subscribeAssignmentAccessRevoked((event) => {
      if (event.assignmentId && event.assignmentId !== assignmentId) {
        return;
      }
      if (role === 'delivery') {
        setMessages([]);
        setOptimisticMessages([]);
        setDraftText('');
        onAccessLost?.('Assignment access was revoked. Conversation access cleared.');
      } else {
        void fetchFullOrCatchUp('reconnect');
      }
    });

    const unsubOrders = subscribeOrderEvents((event) => {
      if (event.orderId !== orderId) {
        return;
      }
      if (
        event.status === 'Delivered' ||
        event.status === 'DeliveryFailed' ||
        event.status === 'Cancelled' ||
        event.status === 'ReadyForPickup'
      ) {
        if (role === 'customer') {
          setSummary((prev) => {
            if (!prev) {
              return prev;
            }
            const updated: ChatThreadSummaryDto = {
              ...prev,
              orderStatus: event.status,
              canSend: false,
              readOnlyReason: `Messaging closed because this order is now ${event.status}. History remains readable.`,
            };
            onThreadSummaryChange?.(updated);
            return updated;
          });
        } else {
          setMessages([]);
          setOptimisticMessages([]);
          setDraftText('');
          onAccessLost?.(`Trip ended (${event.status}).`);
        }
      }
    });

    const unsubReset = subscribePrincipalReset(() => {
      setMessages([]);
      setOptimisticMessages([]);
      setDraftText('');
    });

    return () => {
      unsubMsg();
      unsubRead();
      unsubRevoked();
      unsubAccessRevoked();
      unsubOrders();
      unsubReset();
    };
  }, [
    assignmentId,
    fetchFullOrCatchUp,
    onAccessLost,
    onThreadSummaryChange,
    orderId,
    role,
    subscribeAssignmentAccessRevoked,
    subscribeAssignmentRevoked,
    subscribeChatMessages,
    subscribeChatReadUpdated,
    subscribeOrderEvents,
    subscribePrincipalReset,
    viewerUserId,
  ]);

  // Monotonically advance read cursor when counterparty messages are visible
  useEffect(() => {
    const latestIncoming = findLatestIncomingChatMessage(messages, role);
    if (!latestIncoming) {
      return;
    }
    if (
      lastMarkedReadRef.current === latestIncoming.id ||
      summary?.lastReadMessageId === latestIncoming.id ||
      readInFlightRef.current
    ) {
      return;
    }

    let cancelled = false;
    readInFlightRef.current = true;

    void apiFetch<{
      assignmentId: string;
      lastReadMessageId: string;
      readAt: string;
      unreadCount: number;
      updated: boolean;
    }>(`/api/chat/${encodeURIComponent(assignmentId)}/read`, {
      method: 'PATCH',
      body: { lastReadMessageId: latestIncoming.id },
    })
      .then((res) => {
        if (cancelled) {
          return;
        }
        lastMarkedReadRef.current = res.data.lastReadMessageId;
        setSummary((prev) => {
          if (!prev) {
            return prev;
          }
          const updated: ChatThreadSummaryDto = {
            ...prev,
            unreadCount: res.data.unreadCount,
            lastReadMessageId: res.data.lastReadMessageId,
            lastReadMessageAt: res.data.readAt,
          };
          onThreadSummaryChange?.(updated);
          return updated;
        });
      })
      .catch(() => {
        // Retry naturally on next message or reconnect without breaking UI
      })
      .finally(() => {
        readInFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [assignmentId, messages, onThreadSummaryChange, role, summary?.lastReadMessageId]);

  const handleLoadOlder = async (): Promise<void> => {
    if (!nextBeforeCursor || loadingOlder) {
      return;
    }
    const targetAssignmentId = assignmentId;
    setLoadingOlder(true);
    setLoadError(null);
    try {
      const response = await apiFetch<ChatHistoryResponseDto>(
        `/api/chat/${encodeURIComponent(assignmentId)}?before=${encodeURIComponent(nextBeforeCursor)}&limit=20`,
      );
      if (activeAssignmentRef.current !== targetAssignmentId) {
        return;
      }
      const container = messageListRef.current;
      if (container) {
        scrollRestoreRef.current = {
          prevScrollHeight: container.scrollHeight,
          prevScrollTop: container.scrollTop,
        };
      }
      shouldStickToBottomRef.current = false;
      setMessages((prev) => sortAndDedupeChatMessages(response.data.items, prev));
      setNextBeforeCursor(response.data.nextBeforeCursor);
    } catch (error: unknown) {
      setLoadError(
        error instanceof ApiRequestError
          ? error.message
          : 'Unable to load older messages right now.',
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  const deliverMessage = useCallback(
    async (clientMessageId: string, text: string): Promise<void> => {
      setSendError(null);

      // Mark optimistic entry as sending
      setOptimisticMessages((prev) =>
        prev.map((item) =>
          item.clientMessageId === clientMessageId
            ? { ...item, status: 'sending', errorMessage: undefined }
            : item,
        ),
      );

      // Prefer low-latency Socket command when connected; automatically fall back to REST API-065
      // on disconnect or ack timeout using the identical clientMessageId.
      if (connectionState === 'connected') {
        const socketRes = await sendChatMessage({
          assignmentId,
          clientMessageId,
          text,
        });
        if (socketRes.ok && socketRes.data) {
          const delivered = socketRes.data;
          setMessages((prev) => sortAndDedupeChatMessages(prev, [delivered]));
          setOptimisticMessages((prev) =>
            prev.filter((item) => item.clientMessageId !== clientMessageId),
          );
          return;
        }
        if (!socketRes.timedOut) {
          const errorMsg = socketRes.errorMessage ?? 'Message could not be sent.';
          setOptimisticMessages((prev) =>
            prev.map((item) =>
              item.clientMessageId === clientMessageId
                ? { ...item, status: 'failed', errorMessage: errorMsg }
                : item,
            ),
          );
          setSendError(errorMsg);
          if (socketRes.code === 'CHAT_CLOSED' || socketRes.code === 'FORBIDDEN') {
            setSummary((prev) =>
              prev ? { ...prev, canSend: false, readOnlyReason: errorMsg } : prev,
            );
            if (role === 'delivery' && socketRes.code === 'FORBIDDEN') {
              onAccessLost?.(errorMsg);
            }
          }
          return;
        }
      }

      // REST API-065 fallback (works offline-from-socket and ensures persistence)
      try {
        const restRes = await apiFetch<ChatMessageDto>(
          `/api/chat/${encodeURIComponent(assignmentId)}/messages`,
          {
            method: 'POST',
            body: { clientMessageId, text },
          },
        );
        setMessages((prev) => sortAndDedupeChatMessages(prev, [restRes.data]));
        setOptimisticMessages((prev) =>
          prev.filter((item) => item.clientMessageId !== clientMessageId),
        );
      } catch (error: unknown) {
        const errorMsg =
          error instanceof ApiRequestError
            ? error.message
            : 'Network interruption while sending message. Retry uses the same message ID safely.';
        setOptimisticMessages((prev) =>
          prev.map((item) =>
            item.clientMessageId === clientMessageId
              ? { ...item, status: 'failed', errorMessage: errorMsg }
              : item,
          ),
        );
        setSendError(errorMsg);

        if (
          error instanceof ApiRequestError &&
          (error.code === 'CHAT_CLOSED' || error.code === 'FORBIDDEN')
        ) {
          setSummary((prev) =>
            prev ? { ...prev, canSend: false, readOnlyReason: errorMsg } : prev,
          );
          if (role === 'delivery' && error.code === 'FORBIDDEN') {
            onAccessLost?.(errorMsg);
          }
        }
      }
    },
    [assignmentId, connectionState, onAccessLost, role, sendChatMessage],
  );

  const normalizedDraft = useMemo(() => normalizeComposerText(draftText), [draftText]);
  const draftTooLong = normalizedDraft.length > CHAT_MAX_TEXT_LENGTH;
  const canSendNow = Boolean(summary?.canSend) && normalizedDraft.length > 0 && !draftTooLong;

  const submitMessage = (): void => {
    if (!summary?.canSend) {
      return;
    }
    if (normalizedDraft.length === 0) {
      setSendError('Please enter a message before sending.');
      return;
    }
    if (normalizedDraft.length > CHAT_MAX_TEXT_LENGTH) {
      setSendError(`Message text cannot exceed ${CHAT_MAX_TEXT_LENGTH} characters.`);
      return;
    }

    const clientMessageId = createChatClientMessageId();
    const pendingEntry: OptimisticOutboundMessage = {
      clientMessageId,
      text: normalizedDraft,
      createdAt: new Date().toISOString(),
      status: 'sending',
    };

    shouldStickToBottomRef.current = true;
    setDraftText('');
    setOptimisticMessages((prev) => [...prev, pendingEntry]);
    void deliverMessage(clientMessageId, normalizedDraft);
  };

  const handleSubmitForm = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    submitMessage();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitMessage();
    }
  };

  const counterpartyLabel =
    summary?.counterpartyName ?? (role === 'customer' ? 'Assigned courier' : 'Customer');

  return (
    <section
      aria-label="Assignment real-time chat"
      data-testid="assignment-chat-panel"
      className="flex flex-col overflow-hidden rounded-xl border border-[#D8E4DE] bg-white"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D8E4DE] bg-[#F7FAF8] px-4 py-3.5 sm:px-5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <MessageSquare aria-hidden="true" className="h-4 w-4 shrink-0 text-[#075E46]" />
            <h2 className="truncate text-sm font-semibold text-[#142B26]">
              Chat with {counterpartyLabel}
            </h2>
            {summary ? (
              <span className="qc-tabular inline-flex items-center rounded border border-[#D8E4DE] bg-white px-2 py-0.5 text-xs font-medium text-[#3C5750]">
                Attempt #{summary.attemptNumber}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-[#3C5750]">
            {summary?.canSend
              ? 'Private assignment channel · plain-text delivery coordination'
              : 'Read-only historical record'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchFullOrCatchUp('reconnect')}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
        >
          <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Sync chat</span>
        </button>
      </div>

      {/* Status & Error Banners */}
      {summary && !summary.canSend ? (
        <div
          role="status"
          className="flex items-start gap-2.5 border-b border-[#F2D3A4] bg-[#FFFBEB] px-4 py-3 text-xs text-[#7A4300]"
        >
          <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{summary.readOnlyReason ?? 'Messaging is closed for this assignment.'}</p>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 border-b border-[#F3C5C1] bg-[#FEF3F2] px-4 py-3 text-xs text-[#7A1B14]"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{loadError}</p>
        </div>
      ) : null}

      {/* Message List */}
      <div
        ref={messageListRef}
        className="flex-1 space-y-3 overflow-y-auto px-4 py-4 sm:px-5"
        style={{ maxHeight: '460px' }}
      >
        {nextBeforeCursor ? (
          <div className="flex justify-center pb-2">
            <button
              type="button"
              disabled={loadingOlder}
              onClick={() => void handleLoadOlder()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 text-xs font-semibold text-[#075E46] hover:border-[#075E46] disabled:opacity-60"
            >
              <ArrowUpCircle aria-hidden="true" className="h-4 w-4" />
              <span>{loadingOlder ? 'Loading older messages...' : 'Load older messages'}</span>
            </button>
          </div>
        ) : null}

        {loadingInitial ? (
          <p className="py-8 text-center text-xs text-[#3C5750]">Loading conversation...</p>
        ) : messages.length === 0 && optimisticMessages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#D8E4DE] bg-[#F7FAF8] px-4 py-8 text-center">
            <p className="text-sm font-medium text-[#142B26]">No messages yet</p>
            <p className="mt-1 text-xs text-[#3C5750]">
              {summary?.canSend
                ? 'Send a short plain-text note about gate codes, landmarks, or drop-off handoff.'
                : 'No messages were exchanged during this delivery attempt.'}
            </p>
          </div>
        ) : (
          <ul className="space-y-3" aria-label="Chat messages">
            {messages.map((msg) => {
              const isOwn = msg.senderRole === role;
              const isReadByCounterparty =
                isOwn &&
                isOwnChatMessageReadByCounterparty(
                  msg,
                  summary?.counterpartyLastReadMessageId ?? null,
                  summary?.counterpartyLastReadAt ?? null,
                );

              return (
                <li
                  key={msg.id}
                  data-testid="chat-message-item"
                  className={`flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm sm:max-w-[75%] ${
                      isOwn
                        ? 'bg-[#075E46] text-white'
                        : 'border border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26]'
                    }`}
                  >
                    <p className="mb-1 text-[11px] font-semibold opacity-80">
                      {isOwn ? 'You' : msg.senderName}
                    </p>
                    <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.text}</p>
                  </div>
                  <div className="qc-tabular mt-1 flex items-center gap-1.5 px-1 text-[11px] text-[#3C5750]">
                    <span>{formatOrderTimestamp(msg.createdAt)}</span>
                    {isOwn ? (
                      <span className="inline-flex items-center gap-0.5 font-medium text-[#075E46]">
                        {isReadByCounterparty ? (
                          <>
                            <CheckCheck aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Read</span>
                          </>
                        ) : (
                          <>
                            <Check aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Sent</span>
                          </>
                        )}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}

            {optimisticMessages.map((pending) => (
              <li
                key={pending.clientMessageId}
                data-testid="chat-optimistic-item"
                className="flex flex-col items-end"
              >
                <div
                  className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm sm:max-w-[75%] ${
                    pending.status === 'failed'
                      ? 'border border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
                      : 'bg-[#075E46]/75 text-white'
                  }`}
                >
                  <p className="mb-1 text-[11px] font-semibold opacity-85">You</p>
                  <p className="whitespace-pre-wrap break-words leading-relaxed">{pending.text}</p>
                </div>
                <div className="mt-1 flex items-center gap-2 px-1 text-[11px]">
                  {pending.status === 'sending' ? (
                    <span className="text-[#3C5750]">Sending...</span>
                  ) : (
                    <>
                      <span className="text-[#B42318]">
                        {pending.errorMessage ?? 'Delivery failed'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void deliverMessage(pending.clientMessageId, pending.text)}
                        className="font-semibold text-[#075E46] underline hover:no-underline"
                      >
                        Retry
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Composer */}
      <form
        onSubmit={handleSubmitForm}
        className="border-t border-[#D8E4DE] bg-[#F7FAF8] p-3.5 sm:p-4"
      >
        {sendError ? (
          <p role="alert" className="mb-2 text-xs font-medium text-[#B42318]">
            {sendError}
          </p>
        ) : null}

        <label htmlFor={`chat-composer-${assignmentId}`} className="sr-only">
          Write a message
        </label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <textarea
            id={`chat-composer-${assignmentId}`}
            rows={2}
            value={draftText}
            onChange={(event) => {
              setDraftText(event.target.value);
              if (sendError) {
                setSendError(null);
              }
            }}
            onKeyDown={handleKeyDown}
            disabled={!summary?.canSend}
            maxLength={CHAT_MAX_TEXT_LENGTH + 50}
            placeholder={
              summary?.canSend
                ? 'Type a plain-text message (1–1,000 characters)...'
                : 'Messaging is locked for this assignment.'
            }
            className="min-h-[56px] w-full flex-1 resize-y rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26] placeholder:text-[#3C5750]/70 focus:border-[#075E46] focus:outline-none disabled:cursor-not-allowed disabled:bg-[#EFF4F1] disabled:text-[#3C5750]"
          />
          <button
            type="submit"
            disabled={!canSendNow}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:cursor-not-allowed disabled:bg-[#9DBAB0]"
          >
            <Send aria-hidden="true" className="h-4 w-4" />
            <span>Send message</span>
          </button>
        </div>

        <div className="qc-tabular mt-1.5 flex items-center justify-between text-[11px] text-[#3C5750]">
          <span>Plain text only · No attachments or scripts</span>
          <span className={draftTooLong ? 'font-semibold text-[#B42318]' : ''}>
            {normalizedDraft.length}/{CHAT_MAX_TEXT_LENGTH}
          </span>
        </div>
      </form>
    </section>
  );
}

function extractSummary(history: ChatHistoryResponseDto): ChatThreadSummaryDto {
  return {
    assignmentId: history.assignmentId,
    orderId: history.orderId,
    orderNumber: history.orderNumber,
    orderStatus: history.orderStatus,
    assignmentStatus: history.assignmentStatus,
    attemptNumber: history.attemptNumber,
    counterpartyName: history.counterpartyName,
    canSend: history.canSend,
    readOnlyReason: history.readOnlyReason,
    retentionCutoffAt: history.retentionCutoffAt,
    unreadCount: history.unreadCount,
    lastReadMessageId: history.lastReadMessageId,
    lastReadMessageAt: history.lastReadMessageAt,
    counterpartyLastReadMessageId: history.counterpartyLastReadMessageId,
    counterpartyLastReadAt: history.counterpartyLastReadAt,
  };
}
