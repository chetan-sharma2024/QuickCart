import type { ChatMessageDto } from '@quickcart/contracts';

export function createChatClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `qc-msg-${crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const randPart = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `qc-msg-${Date.now().toString(36)}-${randPart}`;
}

export function compareChatMessageDtos(left: ChatMessageDto, right: ChatMessageDto): number {
  const leftMs = Date.parse(left.createdAt);
  const rightMs = Date.parse(right.createdAt);
  if (leftMs < rightMs) {
    return -1;
  }
  if (leftMs > rightMs) {
    return 1;
  }
  if (left.id < right.id) {
    return -1;
  }
  if (left.id > right.id) {
    return 1;
  }
  return 0;
}

export function sortAndDedupeChatMessages(
  existing: readonly ChatMessageDto[],
  incoming: readonly ChatMessageDto[],
): ChatMessageDto[] {
  const byKey = new Map<string, ChatMessageDto>();
  const clientKeyToId = new Map<string, string>();

  const insert = (msg: ChatMessageDto): void => {
    const clientKey = `${msg.senderId}:${msg.clientMessageId}`;
    const priorId = clientKeyToId.get(clientKey);
    if (priorId && priorId !== msg.id) {
      byKey.delete(priorId);
    }
    clientKeyToId.set(clientKey, msg.id);
    byKey.set(msg.id, msg);
  };

  for (const msg of existing) {
    insert(msg);
  }
  for (const msg of incoming) {
    insert(msg);
  }

  return Array.from(byKey.values()).sort(compareChatMessageDtos);
}

export function encodeClientAfterCursor(createdAtIso: string, id: string): string | null {
  const ms = Date.parse(createdAtIso);
  if (!Number.isSafeInteger(ms) || ms < 0 || !/^[0-9a-fA-F]{24}$/.test(id)) {
    return null;
  }
  return `v1_${ms.toString(36)}_${id.toLowerCase()}`;
}

export function isOwnChatMessageReadByCounterparty(
  message: ChatMessageDto,
  counterpartyLastReadMessageId: string | null,
  counterpartyLastReadAt: string | null,
): boolean {
  if (!counterpartyLastReadMessageId) {
    return false;
  }
  if (message.id === counterpartyLastReadMessageId) {
    return true;
  }
  if (!counterpartyLastReadAt) {
    return false;
  }
  const msgMs = Date.parse(message.createdAt);
  const readMs = Date.parse(counterpartyLastReadAt);
  if (Number.isNaN(msgMs) || Number.isNaN(readMs)) {
    return false;
  }
  if (msgMs < readMs) {
    return true;
  }
  if (msgMs > readMs) {
    return false;
  }
  return message.id <= counterpartyLastReadMessageId;
}

export function findLatestIncomingChatMessage(
  messages: readonly ChatMessageDto[],
  viewerRole: 'customer' | 'delivery',
): ChatMessageDto | null {
  for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
    const msg = messages[idx];
    if (msg && msg.senderRole !== viewerRole) {
      return msg;
    }
  }
  return null;
}

export function normalizeComposerText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim();
}
