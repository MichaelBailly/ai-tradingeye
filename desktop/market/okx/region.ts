import type { OkxRegion } from "#lib/types/market.ts";

export const OKX_SERVICES: Record<
  OkxRegion,
  { rest: string; websocket: string }
> = {
  global: {
    rest: "https://openapi.okx.com",
    websocket: "wss://ws.okx.com/ws/v5/business",
  },
  eea: {
    rest: "https://eea.okx.com",
    websocket: "wss://wseea.okx.com/ws/v5/business",
  },
  us: {
    rest: "https://us.okx.com",
    websocket: "wss://wsus.okx.com/ws/v5/business",
  },
};
