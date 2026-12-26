import { EventEmitter } from "node:events";

export type UserEvent =
  | { type: "order"; order_id: string; status: string; restaurant: string; at: string }
  | { type: "cart" };

const bus = new EventEmitter();
bus.setMaxListeners(0);

export const publish = (userId: string, event: UserEvent) => bus.emit(userId, event);
export function subscribe(userId: string, fn: (e: UserEvent) => void): () => void {
  bus.on(userId, fn);
  return () => bus.off(userId, fn);
}
