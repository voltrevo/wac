// test-lane: browser — drives Chromium through Playwright, which needs -A
// Canvases let go of in an actual browser: `example/canvases.wac` built as a page, which makes canvases and removes them.
//
// A canvas handed to a worker is named in the document's list and in the worker's, and in no other place once it is
// removed — so a list that keeps it keeps its pixels, in both, for as long as the page is open. Nothing on the page
// shows that; what is counted here is the lists.
//
// **Skipped loudly** when there is no browser, as `view_live.test.ts` is.

import { buildModule, buildPage, findChromium, serve, waitInPage } from "./harness.ts";

const CHROMIUM = findChromium();
const cannotBecause = CHROMIUM.cannot;
if (cannotBecause !== "") {
  console.warn(`SKIPPING the canvas live test: ${cannotBecause}.`);
}

Deno.test({
  name: "a canvas that is removed is let go by the document and by the worker that drew it, and a frame drawn is not copied",
  ignore: cannotBecause !== "",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { chromium } = await import("npm:playwright@1");
    const dir = await Deno.makeTempDir({ prefix: "wac-canvaslive-" });
    let browser;
    let http: { port: number; stop(): Promise<void> } | undefined;
    try {
      await buildPage("example/canvases.wac", dir, ["--grant", "read,write"]);
      await buildModule("example/canvaschild.wac", `${dir}/child`);
      const module = await Deno.readFile(`${dir}/child.wasm`);
      const port = (http = serve(dir)).port;
      browser = await chromium.launch({ executablePath: CHROMIUM.executablePath, args: ["--no-proxy-server"] });
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on("pageerror", (e: Error) => failures.push(String(e)));
      page.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error") failures.push(m.text()); });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
      // The window's program, on the page's disk, and the page again to find it there.
      await page.evaluate(`(async () => {
        const w = await (await (await navigator.storage.getDirectory()).getFileHandle("child.wasm", { create: true })).createWritable();
        await w.write(new Uint8Array(${JSON.stringify([...module])}));
        await w.close();
      })()`);
      await page.reload({ waitUntil: "load" });

      /** What is held now: by the document, and by each worker — its canvases, its keys, and what it passes down. */
      const held = async () => {
        const inPage = await page.evaluate(`wacSurfaceEls.size`) as number;
        const workers: string[] = [];
        for (const w of page.workers()) {
          workers.push(await w.evaluate(`[self.wacSurfaceById.size, wacSurfaces.size, wacSurfaceForward.size].join()`) as string);
        }
        return `${inPage} | ${workers.sort().reverse().join(" | ")}`;
      };
      const settles = async (want: string, when: string) => {
        let got = "";
        for (let i = 0; i < 200 && got !== want; i++) {
          if (i > 0) await new Promise((r) => setTimeout(r, 50));
          got = await held();
        }
        if (got !== want) throw new Error(`${when}: held ${got}, not ${want}${failures.length ? "\n" + failures.join("\n") : ""}`);
      };
      // The page's own two canvases and the window's one: three in the document, two drawn by the page's worker, which
      // passes the third down, and one by the window's.
      const all = "3 | 2,2,1 | 1,1,0";
      await settles(all, "at first");
      for (let i = 0; i < 5; i++) {
        await page.click("#again");
        await page.click("#childagain");
      }
      // Fifteen more were made, each numbered by the document, so what is held is the last three.
      await waitInPage(page, `Math.max(...wacSurfaceEls.keys()) === 18`, null, { timeout: 10_000 });
      await settles(all, "after five others of each");

      // A frame drawn, whole and in part, is the frame asked for, and no copy of it is made on the way.
      const own = [];
      for (const w of page.workers()) if (await w.evaluate(`self.wacSurfaceById.size`) === 2) own.push(w);
      const worker = own[0];
      await worker.evaluate(`(() => {
        self.copied = 0;
        const slice = Uint8Array.prototype.slice;
        Uint8Array.prototype.slice = function (...a) { const r = slice.apply(this, a); if (r.length >= 40000) self.copied += r.length; return r; };
      })()`);
      for (let i = 0; i < 3; i++) await page.click("#redraw");
      await waitInPage(page, `document.getElementById("redrawn").textContent === "3"`, null, { timeout: 10_000 });
      const drawn = await worker.evaluate(`(() => { const c = [...self.wacSurfaceById.values()].find((c) => c.getContext("2d").getImageData(299, 199, 1, 1).data[1] === 255);
        const at = (x, y) => c.getContext("2d").getImageData(x, y, 1, 1).data.join();
        return c ? [c.width + "x" + c.height, at(99, 99), at(100, 99), at(299, 199)].join(" ") : "none"; })()`);
      if (drawn !== "300x200 255,0,0,255 0,255,0,255 0,255,0,255") throw new Error(`the canvas drawn again: ${drawn}`);
      const copied = await worker.evaluate(`self.copied`);
      if (copied !== 0) throw new Error(`three frames drawn: ${copied} bytes of them copied first`);

      // The window removed, its program still running: its canvas goes from all three.
      await page.click("#close");
      await settles("2 | 2,2,0 | 0,0,0", "the window closed");
      if (failures.length > 0) throw new Error(failures.join("\n"));
    } finally {
      await browser?.close();
      await http?.stop();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
