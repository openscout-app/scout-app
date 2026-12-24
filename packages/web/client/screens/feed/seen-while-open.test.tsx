import { afterEach, expect, test } from "bun:test";
import { Window, type HTMLElement as DomElement } from "happy-dom";
import { act } from "react";
import { FeedStream } from "./index.ts";
import { resetHides } from "./feed-hides.ts";
import type { FeedPostHead, FeedResponse } from "../../../shared/api/feed.ts";

// Mark as seen removes a post. The stream holds still while the pointer is over it, so the read that drops the
// post waits; the post must not come back, open, in between.

const head: FeedPostHead = {
  id: "check", version: 1, day: "2026-11-16", at: 1794830400000,
  class: "landed", state: "done", title: "Connection check", caption: null,
  writtenBy: "reply", line: null, reviewed: false, selected: true, score: 1,
  agent: { name: "Ada", harness: "codex" }, others: 0, thread: null,
  lead: { kind: "text", ref: null }, change: null, joined: [], prs: [], prCount: 0,
  forYou: null, backToYou: false, updates: 0, workId: "w1", conversationId: "c1",
  owner: { agentId: "ada", sessionId: "s1", cwd: null }, study: null, project: null,
};
const other: FeedPostHead = { ...head, id: "other", title: "Another post", at: head.at - 60_000 };
const page = (version: number, posts: FeedPostHead[]): FeedResponse => ({
  version, generatedAt: head.at, view: "all", full: true, posts, removed: [],
  days: [{ day: head.day, at: head.at, ids: posts.map((p) => p.id), folded: [] }],
  cursor: null, size: { posts: posts.length, days: 1, reviewed: 0 }, home: null, views: ["all"],
});

afterEach(() => resetHides());

async function onStream(refuse: boolean, run: (at: {
  doc: Window["document"];
  click: (selector: string) => Promise<void>;
  pointer: (type: "pointerover" | "pointerout") => Promise<void>;
}) => Promise<void>) {
  const win = new Window({ url: "https://example.test/" });
  const doc = win.document;
  class Socket extends EventTarget { static OPEN = 1; static CLOSED = 3; readyState = 0; send() {} close() {} }
  let hidden = false;
  let version = 1;
  const globals = {
    window: win, document: doc, location: win.location, WebSocket: Socket, HTMLElement: win.HTMLElement, CSS: win.CSS,
    getComputedStyle: win.getComputedStyle.bind(win), IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input);
      if (path.includes("/api/feed/hides")) {
        if (refuse) return new Response(JSON.stringify({ error: "refused" }), { status: 500 });
        hidden = init?.method === "POST";
        version += 1;
        return Response.json({ ok: true });
      }
      if (path.includes("/api/feed?")) return Response.json(page(version, hidden ? [other] : [head, other]));
      return new Response(null, { status: 404 });
    },
  };
  const restore = Object.keys(globals).map((key) => {
    const was = Object.getOwnPropertyDescriptor(globalThis, key);
    return () => was ? Object.defineProperty(globalThis, key, was) : Reflect.deleteProperty(globalThis, key);
  });
  let unmount: (() => void) | undefined;
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const { createRoot } = await import("react-dom/client");
    const mount = doc.createElement("div");
    doc.body.append(mount);
    const root = createRoot(mount as unknown as HTMLElement);
    unmount = () => root.unmount();
    await act(async () => root.render(<FeedStream navigate={() => {}} sources={null} />));
    const settle = () => new Promise((done) => setTimeout(done, 20));
    await run({
      doc,
      click: async (selector) => {
        const el = doc.querySelector<DomElement>(selector);
        if (!el) throw new Error(`Nothing matches ${selector}`);
        await act(async () => { el.click(); await settle(); });
      },
      pointer: async (type) => {
        const stream = doc.querySelector(".s-feed")!;
        await act(async () => {
          stream.dispatchEvent(new win.PointerEvent(type, { bubbles: true, pointerType: "mouse", relatedTarget: doc.body }));
          // Past the hold's release (use-hand-hold.ts).
          if (type === "pointerout") await new Promise((done) => setTimeout(done, 500));
        });
      },
    });
  } finally {
    await act(async () => unmount?.());
    await win.happyDOM.close();
    for (const reset of restore) reset();
  }
}

const OPEN = ".fd-lightbox";
const SEEN = '.fd-lightbox [title="Gone until something new happens"]';
const POST = '.fd-post[data-post-id="check"]';

test("marking an open post seen closes it for good while the pointer is on the stream", () => onStream(false, async ({ doc, click, pointer }) => {
  await pointer("pointerover");
  await click(POST);
  expect(doc.querySelector(OPEN)).not.toBeNull();

  await click(SEEN);
  expect(doc.querySelector(OPEN)).toBeNull();
  expect(doc.querySelector(POST)).toBeNull();

  // The pointer leaves and the waiting read applies: the operator removed the post, so it leaves no note.
  await pointer("pointerout");
  expect(doc.querySelector(OPEN)).toBeNull();
  expect(doc.querySelector(POST)).toBeNull();
  expect(doc.querySelector(".fd-note")).toBeNull();
  expect(doc.querySelector('.fd-post[data-post-id="other"]')).not.toBeNull();
}));

test("undo brings the post back to the stream, closed", () => onStream(false, async ({ doc, click, pointer }) => {
  await pointer("pointerover");
  await click(POST);
  await click(SEEN);
  await click(".pa-toastAct");
  await pointer("pointerout");
  expect(doc.querySelector(POST)).not.toBeNull();
  expect(doc.querySelector(OPEN)).toBeNull();
}));

test("a refused mark brings the post back closed, with the reason", () => onStream(true, async ({ doc, click, pointer }) => {
  await pointer("pointerover");
  await click(POST);
  await click(SEEN);
  expect(doc.querySelector(POST)).not.toBeNull();
  expect(doc.querySelector(OPEN)).toBeNull();
  expect(doc.querySelector(".pa-toast")?.textContent).toContain("Not marked as seen");
}));
