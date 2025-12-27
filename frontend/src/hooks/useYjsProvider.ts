import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "../lib/WebsocketProvider";

interface UseYjsProviderOptions {
  serverUrl?: string;
  resyncInterval?: number;
}

export function useYjsProvider(
  roomId: string,
  options: UseYjsProviderOptions = {}
) {
  const [doc] = useState(() => new Y.Doc());
  const [provider, setProvider] = useState<WebsocketProvider | null>(null);
  const [synced, setSynced] = useState(false);
  const providerRef = useRef<WebsocketProvider | null>(null);

  useEffect(() => {
    const wsProvider = new WebsocketProvider(
      options.serverUrl || "ws://localhost:1234",
      roomId,
      doc,
      {
        connect: true,
        resyncInterval: options.resyncInterval || -1,
      }
    );

    providerRef.current = wsProvider;

    queueMicrotask(() => {
      setProvider(wsProvider);
    });

    // 监听同步状态
    const syncInterval = setInterval(() => {
      setSynced(wsProvider.synced);
    }, 100);

    return () => {
      clearInterval(syncInterval);
      wsProvider.destroy();
      providerRef.current = null;
    };
  }, [roomId, doc, options.serverUrl, options.resyncInterval]);

  return { doc, provider, synced };
}
