import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../lib/app-error.js';
import type { AuthUser } from '../../http/middlewares/auth.js';

export type ListInput = {
  cursor?: bigint;
  limit: number;
  unreadOnly: boolean;
};

function toDto(n: {
  id: bigint;
  type: string;
  title: string;
  body: string | null;
  data: Prisma.JsonValue;
  readAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: n.id.toString(),
    type: n.type,
    title: n.title,
    body: n.body,
    data: n.data,
    readAt: n.readAt,
    createdAt: n.createdAt,
  };
}

export async function list(user: AuthUser, opts: ListInput) {
  const where: Prisma.NotificationWhereInput = {
    userId: user.id,
    ...(opts.unreadOnly ? { readAt: null } : {}),
  };
  const rows = await prisma.notification.findMany({
    where,
    orderBy: [{ id: 'desc' }],
    take: opts.limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      type: true,
      title: true,
      body: true,
      data: true,
      readAt: true,
      createdAt: true,
    },
  });

  const hasMore = rows.length > opts.limit;
  const slice = hasMore ? rows.slice(0, opts.limit) : rows;
  const last = slice[slice.length - 1];
  const nextCursor = hasMore && last ? last.id.toString() : null;
  const unreadCount = await prisma.notification.count({
    where: { userId: user.id, readAt: null },
  });
  return { items: slice.map(toDto), nextCursor, unreadCount };
}

export async function markRead(user: AuthUser, id: bigint): Promise<{ id: string }> {
  const result = await prisma.notification.updateMany({
    where: { id, userId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  if (result.count === 0) {
    // Distinguish not-found-or-already-read.
    const exists = await prisma.notification.findFirst({
      where: { id, userId: user.id },
      select: { id: true },
    });
    if (!exists) throw AppError.notFound('notification_not_found');
  }
  return { id: id.toString() };
}

export async function markAllRead(user: AuthUser): Promise<{ updated: number }> {
  const result = await prisma.notification.updateMany({
    where: { userId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  return { updated: result.count };
}
