import { useCallback, useEffect, useRef, useState } from "react";
import {
  ReactFlow,
  Controls,
  Background,
  useNodesState,
  useEdgesState,
  addEdge,
  BackgroundVariant,
  ConnectionMode,
  useReactFlow,
  ReactFlowProvider,
  type Connection,
  type Edge,
  type Node,
  NodeChange,
  EdgeChange,
} from "reactflow";
import "reactflow/dist/style.css";
import Cursor from "./Cursor";
import { useYjsProvider } from "../hooks/useYjsProvider";

interface NodeData {
  label: string;
}

interface AwarenessState {
  cursor: { x: number; y: number } | null;
  color: string;
  clientId: number;
}

const generateRandomColor = () =>
  "#" + Math.floor(Math.random() * 16777215).toString(16);

const initialNodes: Node<NodeData>[] = [
  {
    id: "1",
    type: "input",
    data: { label: "Node 1" },
    position: { x: 250, y: 25 },
  },
  {
    id: "2",
    data: { label: "Node 2" },
    position: { x: 100, y: 125 },
  },
  {
    id: "3",
    type: "output",
    data: { label: "Node 3" },
    position: { x: 250, y: 250 },
  },
];

function CanvasContent() {
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [cursors, setCursors] = useState<Map<number, AwarenessState>>(
    new Map()
  );
  const [currentClientId, setCurrentClientId] = useState<number | null>(null);

  // 使用自定义的 Yjs Provider Hook
  const { doc, provider } = useYjsProvider("flow-room", {
    serverUrl: "ws://localhost:1234",
    resyncInterval: -1, // 禁用自动重新同步
  });

  const flowRef = useRef<HTMLDivElement>(null);
  const userColor = useRef(generateRandomColor());

  // 获取 ReactFlow 实例以访问 viewport
  const reactFlowInstance = useReactFlow();

  useEffect(() => {
    if (!provider) return;

    const nodesMap = doc.getMap("nodes");
    const edgesMap = doc.getMap("edges");

    const clientId = provider.awareness.clientID;

    provider.awareness.setLocalState({
      cursor: null,
      color: userColor.current,
      clientId: clientId,
    });

    const handleAwarenessChange = () => {
      const states = new Map(
        provider.awareness.getStates() as Map<number, AwarenessState>
      );
      setCursors(states);
    };

    provider.awareness.on("change", handleAwarenessChange);

    if (nodesMap.size === 0) {
      initialNodes.forEach((node) => {
        nodesMap.set(node.id, JSON.parse(JSON.stringify(node)));
      });
    }

    nodesMap.observe(() => {
      const yNodes = Array.from(nodesMap.values()) as Node<NodeData>[];
      const validNodes = yNodes.map((node) => ({
        id: node.id,
        type: node.type || "default",
        data: node.data,
        position: {
          x: node.position.x,
          y: node.position.y,
        },
      }));
      setNodes(validNodes);
    });

    edgesMap.observe(() => {
      const yEdges = Array.from(edgesMap.values()) as Edge[];
      setEdges(yEdges);
    });

    const initialYNodes = Array.from(nodesMap.values()) as Node<NodeData>[];
    const validNodes = initialYNodes.map((node) => ({
      id: node.id,
      type: node.type || "default",
      data: node.data,
      position: {
        x: node.position.x,
        y: node.position.y,
      },
    }));
    setNodes(validNodes);
    setEdges(Array.from(edgesMap.values()) as Edge[]);

    // 在异步操作后设置客户端 ID，避免同步 setState
    Promise.resolve().then(() => {
      setCurrentClientId(clientId);
    });

    return () => {
      provider.awareness.off("change", handleAwarenessChange);
    };
  }, [doc, provider, setNodes, setEdges]);

  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      onNodesChange(changes);

      if (!doc) return;

      changes.forEach((change) => {
        if (change.type === "position") {
          const node = nodes.find((n) => n.id === change.id);
          if (node) {
            const updatedNode = {
              ...node,
              position: change.position || node.position,
            };
            doc
              .getMap("nodes")
              .set(change.id, JSON.parse(JSON.stringify(updatedNode)));
          }
        }
      });
    },
    [nodes, onNodesChange, doc]
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      onEdgesChange(changes);

      if (!doc) return;

      changes.forEach((change) => {
        if (change.type === "remove") {
          doc.getMap("edges").delete(change.id);
        }
      });
    },
    [onEdgesChange, doc]
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;

      const newEdge: Edge = {
        id: `e${connection.source}-${connection.target}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle || undefined,
        targetHandle: connection.targetHandle || undefined,
      };

      if (doc) {
        doc.getMap("edges").set(newEdge.id, newEdge);
      }

      setEdges((eds) => addEdge(connection, eds));
    },
    [setEdges, doc]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!provider?.awareness || !flowRef.current) return;

      const bounds = flowRef.current.getBoundingClientRect();
      // 获取相对于容器的坐标
      const x = e.clientX - bounds.left;
      const y = e.clientY - bounds.top;

      // 将屏幕坐标转换为 ReactFlow 的内部坐标（考虑缩放和平移）
      const flowPosition = reactFlowInstance.screenToFlowPosition({ x, y });

      provider.awareness.setLocalState({
        cursor: flowPosition,
        color: userColor.current,
        clientId: provider.awareness.clientID,
      });
    },
    [reactFlowInstance, provider]
  );

  const handleMouseLeave = useCallback(() => {
    if (!provider?.awareness) return;

    provider.awareness.setLocalState({
      cursor: null,
      color: userColor.current,
      clientId: provider.awareness.clientID,
    });
  }, [provider]);

  return (
    <div
      ref={flowRef}
      style={{ width: "100vw", height: "100vh", position: "relative" }}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={onConnect}
        onNodeDrag={handleMouseMove}
        connectionMode={ConnectionMode.Loose}
        fitView
      >
        <Controls />
        <Background variant={BackgroundVariant.Dots} gap={12} size={1} />
      </ReactFlow>

      {Array.from(cursors.entries()).map(([clientId, state]) => {
        if (!state.cursor || clientId === currentClientId) {
          return null;
        }

        // 将 ReactFlow 内部坐标转换回屏幕坐标
        const screenPosition = reactFlowInstance.flowToScreenPosition({
          x: state.cursor.x,
          y: state.cursor.y,
        });

        return (
          <Cursor
            key={clientId}
            x={screenPosition.x}
            y={screenPosition.y}
            color={state.color}
          />
        );
      })}
    </div>
  );
}

// 用 ReactFlowProvider 包裹以提供 ReactFlow context
export default function Canvas() {
  return (
    <ReactFlowProvider>
      <CanvasContent />
    </ReactFlowProvider>
  );
}
