import { expect, it } from "vitest";
import { OKX_SERVICES } from "./region.ts";

it("maps each OKX Region to its production REST and business WebSocket endpoints", () => {
  expect(OKX_SERVICES).toEqual({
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
  });
});
