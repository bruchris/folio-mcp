import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { apiKeyAuth, FolioClient } from "../src/client.js";
import type { HttpGet } from "../src/receipt-source.js";
import { createServer, type ServerOptions } from "../src/server.js";

const PDF = Buffer.from("%PDF-1.7\nsynthetic receipt\n%%EOF");

type Recorded = { method: string; url: string; headers: Headers; body?: unknown };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function vendor(handler: (req: Recorded) => Response | Promise<Response>) {
  const requests: Recorded[] = [];
  const folio = new FolioClient({
    auth: apiKeyAuth("synthetic"),
    fetch: async (input, init) => {
      const req = { method: init?.method ?? "GET", url: String(input), headers: new Headers(init?.headers), body: init?.body };
      requests.push(req);
      return handler(req);
    },
  });
  return { folio, requests };
}

async function connect(folio: FolioClient, options: ServerOptions = {}) {
  const mcp = createServer(folio, options);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([mcp.connect(st), client.connect(ct)]);
  return { client, close: async () => { await client.close(); await mcp.close(); } };
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return (result.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("");
}

describe("folio_upload_attachment sources", () => {
  it("previews base64 uploads with size and type but without echoing the content", async () => {
    const { folio, requests } = vendor(() => jsonResponse({}));
    const { client, close } = await connect(folio, { allowLocalFiles: false });
    try {
      const contentBase64 = PDF.toString("base64");
      const result = await client.callTool({ name: "folio_upload_attachment", arguments: { eventId: "evt-1", contentBase64, filename: "faktura" } });
      const text = textOf(result);
      expect(result.isError).toBeFalsy();
      expect(text).toContain(`[${PDF.byteLength} bytes]`);
      expect(text).toContain("application/pdf");
      expect(text).toContain("faktura.pdf");
      expect(text).not.toContain(contentBase64);
      expect(requests).toHaveLength(0);
    } finally { await close(); }
  });

  it("uploads base64 content in remote mode with sniffed type and UTF-8 file name", async () => {
    const { folio, requests } = vendor((req) => req.method === "POST" ? jsonResponse({ id: "att-9" }) : jsonResponse({ event: { id: "evt-1", attachments: [] } }));
    const { client, close } = await connect(folio, { allowLocalFiles: false });
    try {
      const result = await client.callTool({ name: "folio_upload_attachment", arguments: { eventId: "evt-1", contentBase64: PDF.toString("base64"), filename: "Kvittering øl.pdf", confirm: true } });
      expect(result.isError).toBeFalsy();
      expect(textOf(result)).toContain("att-9");
      const post = requests.find((r) => r.method === "POST")!;
      expect(post.url).toBe("https://api.folio.no/v2/events/evt-1/attachments");
      expect(post.headers.get("content-type")).toBe("application/pdf");
      expect(post.headers.get("content-disposition")).toContain("filename*=UTF-8''Kvittering%20%C3%B8l.pdf");
      expect(Buffer.from(post.body as Uint8Array).equals(PDF)).toBe(true);
    } finally { await close(); }
  });

  it("downloads a URL receipt server-side and never returns the query string", async () => {
    const { folio, requests } = vendor((req) => req.method === "POST" ? jsonResponse({ id: "att-2" }) : jsonResponse({ event: { id: "evt-1", attachments: [] } }));
    const urls: string[] = [];
    const get: HttpGet = async (url) => { urls.push(url.toString()); return { status: 200, headers: { "content-disposition": 'attachment; filename="vercel-invoice.pdf"' }, bytes: new Uint8Array(PDF) }; };
    const { client, close } = await connect(folio, { allowLocalFiles: false, urlFetch: { get } });
    try {
      const url = "https://files.example.com/download?tempauth=SECRET";
      const preview = await client.callTool({ name: "folio_upload_attachment", arguments: { eventId: "evt-1", url } });
      expect(textOf(preview)).not.toContain("SECRET");
      expect(urls).toHaveLength(0);
      const result = await client.callTool({ name: "folio_upload_attachment", arguments: { eventId: "evt-1", url, confirm: true } });
      expect(result.isError).toBeFalsy();
      expect(textOf(result)).toContain("vercel-invoice.pdf");
      expect(textOf(result)).not.toContain("SECRET");
      expect(urls).toEqual([url]);
      expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
    } finally { await close(); }
  });

  it("refuses URLs outside the host allowlist and when URL fetching is disabled", async () => {
    const { folio } = vendor(() => jsonResponse({}));
    const restricted = await connect(folio, { urlFetch: { allowedHosts: [".sharepoint.com"] } });
    try {
      const result = await restricted.client.callTool({ name: "folio_upload_attachment", arguments: { eventId: "evt-1", url: "https://files.example.com/a.pdf" } });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("FOLIO_UPLOAD_URL_ALLOWED_HOSTS");
    } finally { await restricted.close(); }
    const disabled = await connect(folio, { urlFetch: { disabled: true } });
    try {
      const result = await disabled.client.callTool({ name: "folio_upload_attachment", arguments: { eventId: "evt-1", url: "https://files.example.com/a.pdf", confirm: true } });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("disabled");
    } finally { await disabled.close(); }
  });

  it("requires exactly one source", async () => {
    const { folio, requests } = vendor(() => jsonResponse({}));
    const { client, close } = await connect(folio);
    try {
      const none = await client.callTool({ name: "folio_upload_attachment", arguments: { eventId: "evt-1", confirm: true } });
      expect(none.isError).toBe(true);
      const two = await client.callTool({ name: "folio_upload_attachment", arguments: { eventId: "evt-1", url: "https://a.example.com/x.pdf", contentBase64: PDF.toString("base64"), confirm: true } });
      expect(two.isError).toBe(true);
      expect(textOf(two)).toContain("exactly one");
      expect(requests).toHaveLength(0);
    } finally { await close(); }
  });

  it("skips a duplicate upload unless allowDuplicate is set", async () => {
    const { folio, requests } = vendor((req) => req.method === "POST"
      ? jsonResponse({ id: "att-new" })
      : jsonResponse({ event: { id: "evt-1", attachments: [{ id: "att-old", filename: "faktura.pdf", fileSize: PDF.byteLength }] } }));
    const { client, close } = await connect(folio, { allowLocalFiles: false });
    try {
      const args = { eventId: "evt-1", contentBase64: PDF.toString("base64"), filename: "faktura.pdf", confirm: true };
      const skipped = await client.callTool({ name: "folio_upload_attachment", arguments: args });
      expect(skipped.isError).toBeFalsy();
      expect(textOf(skipped)).toContain("att-old");
      expect(textOf(skipped)).toContain('"uploaded": false');
      expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
      const forced = await client.callTool({ name: "folio_upload_attachment", arguments: { ...args, allowDuplicate: true } });
      expect(textOf(forced)).toContain("att-new");
      expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
    } finally { await close(); }
  });
});

describe("folio_list_categories", () => {
  it("collects categories used by events, with details and usage counts", async () => {
    const { folio, requests } = vendor((req) => {
      if (req.url.includes("/categories/cat-a")) return jsonResponse({ title: "Programvare", accountNumber: 6553, vatCode: 1, vatRate: 25, requiresAttachment: true });
      if (req.url.includes("/categories/cat-b")) return jsonResponse({ title: "Reise", accountNumber: 7140 });
      if (req.url.includes("/categories/cat-gone")) return new Response("missing", { status: 404 });
      return jsonResponse({ events: [
        { id: "1", ledgerCategory: { id: "cat-a" }, transactions: [{ id: "t1", bookingDate: "2026-11-02" }] },
        { id: "2", ledgerCategory: { id: "cat-a" }, transactions: [{ id: "t2", bookingDate: "2026-11-20" }] },
        { id: "3", ledgerCategory: { id: "cat-b" }, time: "2026-10-01T10:00:00Z" },
        { id: "4", ledgerCategory: { id: "cat-gone" } },
        { id: "5" },
      ] });
    });
    const { client, close } = await connect(folio);
    try {
      const result = await client.callTool({ name: "folio_list_categories", arguments: { startDate: "2026-01-01" } });
      expect(result.isError).toBeFalsy();
      const data = JSON.parse(textOf(result));
      expect(data.eventsScanned).toBe(5);
      expect(data.count).toBe(3);
      expect(data.categories[0]).toMatchObject({ id: "cat-a", title: "Programvare", accountNumber: 6553, usedCount: 2, lastUsed: "2026-11-20", requiresAttachment: true });
      expect(data.categories.find((c: { id: string }) => c.id === "cat-gone")).toMatchObject({ title: null, usedCount: 1 });
      const list = requests.find((r) => r.url.includes("/events?"))!;
      expect(list.url).toContain("startDate=2026-01-01");
      expect(list.url).not.toContain("includeMerchants");
    } finally { await close(); }
  });
});
