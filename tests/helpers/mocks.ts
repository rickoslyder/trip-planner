export class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();
  public throwOnSet: Error | null = null;
  public throwOnGet: Error | null = null;
  public throwOnRemove: Error | null = null;

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    if (this.throwOnGet) {
      throw this.throwOnGet;
    }
    return this.store.has(key) ? (this.store.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    if (this.throwOnRemove) {
      throw this.throwOnRemove;
    }
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.throwOnSet) {
      throw this.throwOnSet;
    }
    this.store.set(key, String(value));
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.store.entries());
  }
}

export function withBrowserMocks<T>(
  storage: Storage,
  fn: () => T,
  extraWindow?: Partial<Window>
): T {
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      location: { origin: "https://trip-planner.example", pathname: "/", search: "", hash: "" },
      ...extraWindow,
    },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: storage,
  });

  try {
    return fn();
  } finally {
    if (prevWindow) {
      Object.defineProperty(globalThis, "window", prevWindow);
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
    if (prevLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  }
}

export async function withMockFetch<T>(
  mockFetch: typeof fetch,
  fn: () => Promise<T>
): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
}
