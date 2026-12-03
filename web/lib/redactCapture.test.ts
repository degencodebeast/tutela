import { describe, expect, it } from "vitest";
import { redactSecrets } from "./redactCapture";

const SOURCE = "https://rpc.example.invalid/v2/FAKEKEY9abcdef";

describe("redactSecrets", () => {
  it("removes the source value, its scheme-less form and its host with any path, in any case", () => {
    const text = `a ${SOURCE} b rpc.example.invalid/v2/FAKEKEY9abcdef c RPC.Example.INVALID:443/v3/zzz9 d fakekey9ABCDEF`;
    const out = redactSecrets(text, SOURCE);
    expect(out).not.toMatch(/example|invalid|FAKEKEY9|zzz9/i);
    expect(out).toContain("<redacted>");
  });

  it("removes a key that sits before the host", () => {
    const out = redactSecrets("src KEYSECRET9@rpc.example.invalid/v2/x end", "https://KEYSECRET9@rpc.example.invalid/v2/x");
    expect(out).not.toMatch(/KEYSECRET9|example/);
  });

  it("removes any other URL whose host is not local, and keeps local ones", () => {
    const out = redactSecrets('{"error":"fork https://other.invalid/k?x=1 and http://localhost:3049/a and http://127.0.0.1:8649/"}', SOURCE);
    expect(out).not.toMatch(/other\.invalid/);
    expect(out).toContain("http://localhost:3049/a");
    expect(out).toContain("http://127.0.0.1:8649/");
  });

  it("removes a source on a local address and its key, as an upstream error text names them", () => {
    const source = "http://127.0.0.1:8692/v2/FAKEKEY9";
    const out = redactSecrets('{"error":{"message":"Failed to get transaction: http://127.0.0.1:8692/v2/FAKEKEY9 key FAKEKEY9"}}', source);
    expect(out).not.toMatch(/FAKEKEY9|8692/);
  });

  it("keeps an error text whose URL is the local fork's", () => {
    const text = "error sending request for url (http://127.0.0.1:8649/)";
    expect(redactSecrets(text, SOURCE)).toBe(text);
  });

  it("with no source value set it still removes non-local URLs", () => {
    expect(redactSecrets("x https://rpc.example.invalid/v2/key y", "")).toBe("x <redacted> y");
  });

  it("removes a URL whose slashes are escaped, with another host", () => {
    const out = redactSecrets('{"error":"https:\\/\\/other.invalid\\/v2\\/KEYESC1234 end"}', SOURCE);
    expect(out).not.toMatch(/other|KEYESC1234/);
  });

  it("removes a URL that puts a local name and port before an @ and another host", () => {
    const out = redactSecrets("a http://localhost:80@evil.invalid/K b http://127.0.0.1:8649@evil.invalid/K2 c", SOURCE);
    expect(out).not.toMatch(/evil|K2/);
  });
});
