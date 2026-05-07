import EventEmitter from 'node:events';

// In-process pub/sub used to fan notifications out to SSE subscribers. For
// multi-process deploys this would be backed by Redis pubsub on the same
// channel naming (`notify:{userId}`); single-process is enough for now.
const emitter = new EventEmitter();
emitter.setMaxListeners(0);

export type NotifyPayload = {
  id: string;
  type: string;
  title: string;
  body?: string | null;
  data: unknown;
  createdAt: string;
};

function channel(userId: string | bigint): string {
  return `notify:${userId.toString()}`;
}

export function subscribe(
  userId: string | bigint,
  listener: (p: NotifyPayload) => void,
): () => void {
  const ch = channel(userId);
  emitter.on(ch, listener);
  return () => {
    emitter.off(ch, listener);
  };
}

export function publish(userId: string | bigint, payload: NotifyPayload): void {
  emitter.emit(channel(userId), payload);
}

// For tests / shutdown.
export function clearAll(): void {
  emitter.removeAllListeners();
}
