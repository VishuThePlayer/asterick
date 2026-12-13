import { describe, expect, it } from "vitest";
import { decodeUtf8Json } from "../src/utf8-json.js";

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

describe("decodeUtf8Json", () => {
  it("keeps arrows and emoji intact", () => {
    expect(decodeUtf8Json(bytesOf('{"text":"7 days → 2K 🚀"}'))).toEqual({ value: { text: "7 days → 2K 🚀" } });
  });
  it("refuses Windows-1252 bytes instead of garbling them", () => {
    expect(decodeUtf8Json(new Uint8Array([123, 34, 97, 34, 58, 34, 0xe2, 34, 125]).buffer)).toHaveProperty("error");
  });
});
