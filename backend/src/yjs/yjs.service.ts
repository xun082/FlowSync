import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import * as WebSocket from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as map from 'lib0/map';

const wsReadyStateOpen = 1;
const messageSync = 0;
const messageAwareness = 1;

const docs: Map<string, WSSharedDoc> = new Map();

class WSSharedDoc extends Y.Doc {
  name: string;
  conns: Map<WebSocket, Set<number>>;
  awareness: awarenessProtocol.Awareness;

  constructor(name: string) {
    super({ gc: true });
    this.name = name;
    this.conns = new Map();
    this.awareness = new awarenessProtocol.Awareness(this);
  }
}

const getYDoc = (docname: string): WSSharedDoc =>
  map.setIfUndefined(docs, docname, () => new WSSharedDoc(docname));

const send = (doc: WSSharedDoc, conn: WebSocket, m: Uint8Array) => {
  if (conn.readyState === wsReadyStateOpen) {
    try {
      conn.send(m);
    } catch (e) {
      // 忽略发送错误
    }
  }
};

@Injectable()
export class YjsService implements OnModuleInit {
  private wss: WebSocket.Server;
  private logger = new Logger('YjsService');

  onModuleInit() {
    this.wss = new WebSocket.Server({ port: 1234 });

    this.wss.on('connection', (conn: WebSocket, req: any) => {
      const url = req.url || '/';
      const docName = url.slice(1).split('?')[0] || 'default';
      this.setupWSConnection(conn, docName);
    });

    this.wss.on('error', (error) => {
      this.logger.error('WebSocket Server error:', error);
    });

    this.logger.log('WebSocket server initialized on port 1234');
  }

  private setupWSConnection(conn: WebSocket, docName: string) {
    conn.binaryType = 'arraybuffer';
    const doc = getYDoc(docName);
    doc.conns.set(conn, new Set());

    // 错误处理
    conn.on('error', (error) => {
      this.logger.error(`WebSocket error in room ${docName}:`, error);
    });

    // 处理消息
    conn.on('message', (message: ArrayBuffer | Buffer) => {
      try {
        const uint8Array =
          message instanceof ArrayBuffer
            ? new Uint8Array(message)
            : new Uint8Array(
                message.buffer,
                message.byteOffset,
                message.byteLength,
              );

        const encoder = encoding.createEncoder();
        const decoder = decoding.createDecoder(uint8Array);
        const messageType = decoding.readVarUint(decoder);

        switch (messageType) {
          case messageSync:
            encoding.writeVarUint(encoder, messageSync);
            syncProtocol.readSyncMessage(decoder, encoder, doc, null);
            if (encoding.length(encoder) > 1) {
              send(doc, conn, encoding.toUint8Array(encoder));
            }
            break;
          case messageAwareness:
            awarenessProtocol.applyAwarenessUpdate(
              doc.awareness,
              decoding.readVarUint8Array(decoder),
              conn,
            );
            break;
        }
      } catch (err) {
        this.logger.error('Error handling message:', err);
      }
    });

    // 发送初始同步（延迟以确保连接完全建立）
    setImmediate(() => {
      if (conn.readyState === wsReadyStateOpen) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, messageSync);
        syncProtocol.writeSyncStep1(encoder, doc);
        const syncMessage = encoding.toUint8Array(encoder);
        send(doc, conn, syncMessage);

        const awarenessStates = doc.awareness.getStates();
        if (awarenessStates.size > 0) {
          const awarenessEncoder = encoding.createEncoder();
          encoding.writeVarUint(awarenessEncoder, messageAwareness);
          encoding.writeVarUint8Array(
            awarenessEncoder,
            awarenessProtocol.encodeAwarenessUpdate(
              doc.awareness,
              Array.from(awarenessStates.keys()),
            ),
          );
          send(doc, conn, encoding.toUint8Array(awarenessEncoder));
        }
      }
    });

    // 监听 awareness 变化
    const awarenessChangeHandler = ({
      added,
      updated,
      removed,
    }: {
      added: Array<number>;
      updated: Array<number>;
      removed: Array<number>;
    }) => {
      const changedClients = added.concat(updated, removed);
      const connControlledIDs = doc.conns.get(conn);
      if (connControlledIDs !== undefined) {
        added.forEach((clientID) => connControlledIDs.add(clientID));
        removed.forEach((clientID) => connControlledIDs.delete(clientID));
      }

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, messageAwareness);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(doc.awareness, changedClients),
      );
      const buff = encoding.toUint8Array(encoder);
      doc.conns.forEach((_, c) => send(doc, c, buff));
    };
    doc.awareness.on('update', awarenessChangeHandler);

    // 监听文档更新
    const updateHandler = (update: Uint8Array) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, messageSync);
      syncProtocol.writeUpdate(encoder, update);
      const message = encoding.toUint8Array(encoder);
      doc.conns.forEach((_, c) => send(doc, c, message));
    };
    doc.on('update', updateHandler);

    // 清理连接
    conn.on('close', () => {
      const controlledIds = doc.conns.get(conn);
      doc.conns.delete(conn);
      doc.awareness.off('update', awarenessChangeHandler);
      doc.off('update', updateHandler);

      if (controlledIds) {
        awarenessProtocol.removeAwarenessStates(
          doc.awareness,
          Array.from(controlledIds),
          null,
        );
      }

      if (doc.conns.size === 0) {
        doc.destroy();
        docs.delete(docName);
      }
    });
  }
}
