export type GatewayStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'NOT_FOUND';
const TIMEOUT_MS = 3000;

export interface GatewayClient {
  createOrder(orderId: string, amountPaise: number): Promise<'created' | 'timeout'>;
  status(orderId: string): Promise<{ status: GatewayStatus; gatewayTxnId?: string }>;
}

export function gatewayClient(baseUrl: string, callbackUrl: string): GatewayClient {
  return {
    async createOrder(orderId, amountPaise) {
      try {
        const res = await fetch(`${baseUrl}/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orderId, amountPaise, callbackUrl }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`gateway answered ${res.status}`);
        return 'created';
      } catch (err) {
        if ((err as Error).name === 'TimeoutError') return 'timeout';
        throw err;
      }
    },
    async status(orderId) {
      const res = await fetch(`${baseUrl}/orders/${encodeURIComponent(orderId)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`gateway status answered ${res.status}`);
      return (await res.json()) as { status: GatewayStatus; gatewayTxnId?: string };
    },
  };
}
