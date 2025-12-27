import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";

interface WebsocketProviderOptions {
  connect?: boolean;
  awareness?: awarenessProtocol.Awareness;
  params?: Record<string, string>;
  resyncInterval?: number;
}

export class WebsocketProvider {
  private ws: WebSocket | null = null;
  private wsconnected = false;
  private wsconnecting = false;
  private wsUnsuccessfulReconnects = 0;
  private messageQueue: Uint8Array[] = [];
  public synced = false;
  public awareness: awarenessProtocol.Awareness;

  constructor(
    private serverUrl: string,
    private roomname: string,
    public doc: Y.Doc,
    options: WebsocketProviderOptions = {}
  ) {
    this.awareness =
      options.awareness || new awarenessProtocol.Awareness(this.doc);

    this.setupDocumentListeners();
    this.setupAwarenessListeners();

    if (options.connect !== false) {
      this.connect();
    }

    if (options.resyncInterval && options.resyncInterval > 0) {
      setInterval(() => {
        if (this.ws && this.wsconnected) {
          this.sendSyncStep1();
        }
      }, options.resyncInterval);
    }
  }

  private setupDocumentListeners() {
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== this && this.wsconnected) {
        this.sendUpdate(update);
      }
    });
  }

  private setupAwarenessListeners() {
    this.awareness.on(
      "update",
      (
        {
          added,
          updated,
          removed,
        }: {
          added: number[];
          updated: number[];
          removed: number[];
        },
        origin: unknown
      ) => {
        if (origin !== this && this.wsconnected) {
          const changedClients = added.concat(updated).concat(removed);
          this.sendAwarenessUpdate(changedClients);
        }
      }
    );

    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", () => {
        awarenessProtocol.removeAwarenessStates(
          this.awareness,
          [this.doc.clientID],
          "window unload"
        );
      });
    }
  }

  public connect() {
    if (this.wsconnecting || this.wsconnected) {
      return;
    }

    this.wsconnecting = true;
    this.wsconnected = false;
    this.synced = false;

    const url = new URL(this.serverUrl);
    url.searchParams.set("room", this.roomname);

    this.ws = new WebSocket(url.toString());
    this.ws.binaryType = "arraybuffer";

    this.ws.onopen = () => {
      this.wsconnecting = false;
      this.wsconnected = true;
      this.wsUnsuccessfulReconnects = 0;

      this.sendSyncStep1();
      this.sendAwarenessUpdate();

      while (this.messageQueue.length > 0) {
        this.send(this.messageQueue.shift()!);
      }
    };

    this.ws.onmessage = (event) => {
      this.handleMessage(new Uint8Array(event.data));
    };

    this.ws.onerror = (error) => {
      console.error("WebSocket 错误:", error);
    };

    this.ws.onclose = () => {
      this.wsconnected = false;
      this.wsconnecting = false;
      this.synced = false;

      if (this.wsUnsuccessfulReconnects < 10) {
        setTimeout(
          () => {
            this.wsUnsuccessfulReconnects++;
            this.connect();
          },
          Math.min(Math.pow(2, this.wsUnsuccessfulReconnects) * 100, 10000)
        );
      }
    };
  }

  public disconnect() {
    if (this.ws) {
      this.ws.close();
    }
  }

  private sendSyncStep1() {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    this.send(encoding.toUint8Array(encoder));
  }

  private sendUpdate(update: Uint8Array) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, update);
    this.send(encoding.toUint8Array(encoder));
  }

  private sendAwarenessUpdate(clients?: number[]) {
    const changedClients =
      clients || Array.from(this.awareness.getStates().keys());
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    const update = awarenessProtocol.encodeAwarenessUpdate(
      this.awareness,
      changedClients
    );
    encoding.writeVarUint8Array(encoder, update);
    this.send(encoding.toUint8Array(encoder));
  }

  private handleMessage(data: Uint8Array) {
    const decoder = decoding.createDecoder(data);
    const encoder = encoding.createEncoder();
    const protocolType = decoding.readVarUint(decoder);

    if (protocolType === 0) {
      const messageType = syncProtocol.readSyncMessage(
        decoder,
        encoder,
        this.doc,
        this
      );
      if (
        messageType === syncProtocol.messageYjsSyncStep2 ||
        messageType === syncProtocol.messageYjsUpdate
      ) {
        if (!this.synced) {
          this.synced = true;
        }
      }
    } else if (protocolType === 1) {
      const update = decoding.readVarUint8Array(decoder);
      awarenessProtocol.applyAwarenessUpdate(this.awareness, update, this);
    }

    if (encoding.length(encoder) > 0) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, 0);
      encoding.writeUint8Array(reply, encoding.toUint8Array(encoder));
      this.send(encoding.toUint8Array(reply));
    }
  }

  private send(data: Uint8Array) {
    if (this.wsconnected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(data);
    } else {
      this.messageQueue.push(data);
    }
  }

  public destroy() {
    awarenessProtocol.removeAwarenessStates(
      this.awareness,
      [this.doc.clientID],
      "provider destroy"
    );
    this.disconnect();
    this.awareness.destroy();
  }
}
