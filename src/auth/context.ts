import { AsyncLocalStorage } from "node:async_hooks";

export type RequestContext = { userId: string; workspaceId: string; printToken?: string };

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(context: RequestContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(context, fn);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}
