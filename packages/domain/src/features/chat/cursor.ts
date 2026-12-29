import { Types } from 'mongoose';
import { ChatDomainError } from './errors.js';

const CHAT_CURSOR_REGEX = /^v1_([0-9a-z]+)_([0-9a-f]{24})$/;

export interface DecodedChatHistoryCursor {
  createdAt: Date;
  id: Types.ObjectId;
}

export function encodeChatHistoryCursor(createdAt: Date, id: Types.ObjectId | string): string {
  const epochMs = createdAt.getTime();
  if (!Number.isSafeInteger(epochMs) || epochMs < 0) {
    throw new ChatDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Cannot encode invalid chat message timestamp.',
    });
  }
  const hexId = typeof id === 'string' ? id : id.toHexString();
  if (!Types.ObjectId.isValid(hexId)) {
    throw new ChatDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Cannot encode invalid chat message identifier.',
    });
  }
  return `v1_${epochMs.toString(36)}_${hexId.toLowerCase()}`;
}

export function decodeChatHistoryCursor(rawCursor: string): DecodedChatHistoryCursor {
  const trimmed = rawCursor.trim();
  const match = CHAT_CURSOR_REGEX.exec(trimmed);
  if (!match) {
    throw new ChatDomainError({
      httpStatus: 400,
      code: 'CURSOR_INVALID',
      message: 'Chat pagination cursor is malformed.',
    });
  }
  const epochMs = Number.parseInt(match[1] ?? '', 36);
  const idHex = match[2] ?? '';
  if (!Number.isSafeInteger(epochMs) || epochMs < 0 || !Types.ObjectId.isValid(idHex)) {
    throw new ChatDomainError({
      httpStatus: 400,
      code: 'CURSOR_INVALID',
      message: 'Chat pagination cursor could not be decoded.',
    });
  }
  const createdAt = new Date(epochMs);
  if (Number.isNaN(createdAt.getTime())) {
    throw new ChatDomainError({
      httpStatus: 400,
      code: 'CURSOR_INVALID',
      message: 'Chat pagination cursor timestamp is invalid.',
    });
  }
  return {
    createdAt,
    id: new Types.ObjectId(idHex),
  };
}

export function compareChatCursors(
  left: { createdAt: Date; id: string | Types.ObjectId },
  right: { createdAt: Date; id: string | Types.ObjectId },
): -1 | 0 | 1 {
  const leftMs = left.createdAt.getTime();
  const rightMs = right.createdAt.getTime();
  if (leftMs < rightMs) {
    return -1;
  }
  if (leftMs > rightMs) {
    return 1;
  }
  const leftHex = typeof left.id === 'string' ? left.id.toLowerCase() : left.id.toHexString();
  const rightHex = typeof right.id === 'string' ? right.id.toLowerCase() : right.id.toHexString();
  if (leftHex < rightHex) {
    return -1;
  }
  if (leftHex > rightHex) {
    return 1;
  }
  return 0;
}
