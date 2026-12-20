import { useEffect, useRef, useCallback, useState } from "react";
import { createMessageBatcher } from "../lib/message-batcher";

interface WebSocketMessage {
  type: string;
  data?: unknown;
  [key: string]: unknown;
}

export interface DistributionEvent {
  type: "distribution_pending" | "distribution_prepared" | "distribution_completed" | "secondary_distribution_completed" | "secondary_sale_recorded";
  contractId: string;
  transactionId: string | number;
  timestamp: string;
  requestedAmount?: string | null;
  tokenId?: string | null;
  batch?: boolean;
  numberOfSales?: number;
  totalRoyalties?: string;
  nftId?: string;
  salePrice?: string;
  royaltyAmount?: string;
}

interface UseWebSocketOptions {
  walletAddress: string | null;
  onNotification?: (notification: unknown) => void;
  onDistributionEvent?: (event: DistributionEvent) => void;
  enabled?: boolean;
  /** Minimum interval between UI updates (default 100 ms → ≤ 10/s). */
  flushIntervalMs?: number;
  /** Messages kept while waiting for the next flush; oldest are dropped. */
  maxQueueSize?: number;
}

const MAX_RECONNECT_ATTEMPTS = 10;

const DISTRIBUTION_EVENT_TYPES = new Set([
  "distribution_prepared",
  "distribution_completed",
  "secondary_distribution_completed",
  "secondary_sale_recorded",
]);

function toNotification(msg: WebSocketMessage): unknown | undefined {
  if (msg.type === "notification") return msg.data;
  if (msg.type === "finality_update") {
    const update = msg.data as { transactionId: number; txHash: string; status: string; errorMessage?: string };
    return {
      type: update.status === "confirmed" ? "confirmed" : update.status === "failed" ? "failed" : "info",
      title: update.status === "confirmed" ? "Transaction Confirmed" : update.status === "failed" ? "Transaction Failed" : "Transaction Timeout",
      message: update.status === "confirmed" ? `Transaction ${update.txHash.slice(0, 8)}... confirmed` : update.errorMessage || "Transaction failed",
      txHash: update.txHash,
      transactionId: update.transactionId,
    };
  }
  if (msg.type === "transaction_status") {
    const update = msg.data as { id: string | number; status: string; errorMessage?: string };
    return {
      type: update.status === "pending" ? "pending" : update.status === "failed" ? "failed" : "info",
      title: update.status === "pending" ? "Transaction Pending" : "Transaction Status",
      message: update.status === "pending" ? "Your transaction is pending on-chain..." : `Transaction status: ${update.status}`,
      transactionId: update.id,
    };
  }
  return undefined;
}

/**
 * Real-time updates over WebSocket (#1602).
 *
 * Messages are parsed as they arrive but applied to React state in batches
 * at most once per `flushIntervalMs`, from a bounded queue, so a sustained
 * stream cannot drive a render per message or grow memory without limit.
 * Callbacks are read through refs, so passing inline handlers does not tear
 * down and reopen the socket on every render. All timers and socket handlers
 * are released on unmount.
 */
export function useWebSocket({
  walletAddress,
  onNotification,
  onDistributionEvent,
  enabled = true,
  flushIntervalMs,
  maxQueueSize,
}: UseWebSocketOptions) {
  const wsRef = useRef<WebSocket | null>(null);
  const onNotificationRef = useRef(onNotification);
  const onDistributionEventRef = useRef(onDistributionEvent);
  onNotificationRef.current = onNotification;
  onDistributionEventRef.current = onDistributionEvent;

  const [connected, setConnected] = useState(false);
  const [lastPong, setLastPong] = useState<number>(Date.now());
  const [reconnectAttempts, setReconnectAttempts] = useState(0);
  const [permanentlyDisconnected, setPermanentlyDisconnected] = useState(false);

  useEffect(() => {
    if (!walletAddress || !enabled || permanentlyDisconnected) return;

    let disposed = false;
    let attempts = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    // Every message in a batch is applied in the same task, so React 18
    // commits the resulting state updates as a single render.
    const batcher = createMessageBatcher<WebSocketMessage>({
      flushIntervalMs,
      maxQueueSize,
      onFlush: (batch) => {
        if (disposed) return;
        let pongAt: number | null = null;
        for (const msg of batch) {
          if (msg.type === "pong") {
            pongAt = Date.now();
            continue;
          }
          if (msg.type === "subscribed") {
            setConnected(true);
            continue;
          }
          const notification = toNotification(msg);
          if (notification !== undefined) onNotificationRef.current?.(notification);

          if (msg.type === "notification" && onDistributionEventRef.current) {
            const data = msg.data as Record<string, unknown> | null;
            if (data && DISTRIBUTION_EVENT_TYPES.has(data.type as string)) {
              onDistributionEventRef.current(data as unknown as DistributionEvent);
            }
          }
        }
        if (pongAt !== null) setLastPong(pongAt);
      },
    });

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      let ws: WebSocket;
      try {
        ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      } catch {
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        attempts = 0;
        setConnected(true);
        setReconnectAttempts(0);
        ws.send(JSON.stringify({ type: "subscribe", walletAddress }));
      };

      ws.onmessage = (event) => {
        try {
          batcher.push(JSON.parse(event.data) as WebSocketMessage);
        } catch {
          /* ignore parse errors */
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setConnected(false);
        const nextAttempt = attempts + 1;
        if (nextAttempt >= MAX_RECONNECT_ATTEMPTS) {
          setPermanentlyDisconnected(true);
          return;
        }
        const delay = Math.min(3000 * Math.pow(2, attempts), 60_000);
        attempts = nextAttempt;
        setReconnectAttempts(nextAttempt);
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      batcher.dispose();
      const ws = wsRef.current;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
        wsRef.current = null;
      }
    };
  }, [walletAddress, enabled, permanentlyDisconnected, flushIntervalMs, maxQueueSize]);

  const send = useCallback((message: unknown) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(message));
    }
  }, []);

  const ping = useCallback(() => {
    send({ type: "ping" });
  }, [send]);

  return { connected, send, ping, lastPong, reconnectAttempts, permanentlyDisconnected };
}
