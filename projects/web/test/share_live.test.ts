// test-lane: browser — drives Chromium through Playwright, which needs -A
// A link shared from a page (`PAGE_SHARE`): `example/sharepage.wac` built as a page and its buttons clicked in Chromium,
// with a share sheet stood in for `navigator.share` (headless Chromium has none) and without one, where the link is
// copied to the clipboard instead.
import { buildPage, serve, waitInPage, findChromium } from "./harness.ts";

function assertEquals<T>(got: T, want: T, msg?: string): void {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) throw new Error(`assertEquals failed${msg === undefined ? "" : ` — ${msg}`}\n  got:  ${a}\n  want: ${b}`);
}

const CHROMIUM = findChromium();
const cannotBecause = CHROMIUM.cannot;
if (cannotBecause !== "") console.warn(`SKIPPING the share live test: ${cannotBecause}.`);

const said = "(() => { const e = document.getElementById('said'); return e !== null && e.textContent !== '…'; })()";

Deno.test({
  name: "a page shares a link through the share sheet, or copies it where there is none",
  ignore: cannotBecause !== "",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { chromium } = await import("npm:playwright@1");
    const dir = await Deno.makeTempDir({ prefix: "web-share-" });
    let browser;
    let http: { port: number; stop(): Promise<void> } | undefined;
    try {
      await buildPage("example/sharepage.wac", dir);
      const port = (http = serve(dir)).port;
      const at = `http://127.0.0.1:${port}/`;
      browser = await chromium.launch({ executablePath: CHROMIUM.executablePath, args: ["--no-proxy-server"] });

      // A share sheet, as a phone's: it hears what was shared, and the person either shares or closes it.
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.addInitScript(() => {
        const w = window as unknown as { __shared: unknown[]; __close: boolean };
        w.__shared = [];
        w.__close = false;
        Object.defineProperty(navigator, "share", {
          value: (data: unknown) => {
            w.__shared.push(data);
            return w.__close ? Promise.reject(new DOMException("closed", "AbortError")) : Promise.resolve();
          },
        });
      });
      await page.goto(`${at}#somewhere`, { waitUntil: "load" });
      await page.click("#mine");
      await waitInPage(page, said, null, { timeout: 30_000 });
      assertEquals(await page.evaluate("document.getElementById('said').textContent"), "shared", "the sheet shared it");
      assertEquals(await page.evaluate("window.__shared"), [{ title: await page.title(), text: "A page worth a look", url: at }],
                   "the page's own address, without its # part, and the sentence");
      await page.evaluate("window.__close = true");
      await page.click("#there");
      await waitInPage(page, `(() => document.getElementById('said').textContent === 'cancelled')()`, null, { timeout: 30_000 });
      assertEquals(await page.evaluate("window.__shared[1].url"), `${at}elsewhere/?x=1`, "a link elsewhere, against the page's address");
      await context.close();

      // No share sheet, as on most desktops: the link goes to the clipboard.
      const plain = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
      const desk = await plain.newPage();
      await desk.goto(`${at}#somewhere`, { waitUntil: "load" });
      assertEquals(await desk.evaluate("typeof navigator.share"), "undefined", "this Chromium has no share sheet");
      await desk.click("#mine");
      await waitInPage(desk, said, null, { timeout: 30_000 });
      assertEquals(await desk.evaluate("document.getElementById('said').textContent"), "copied", "copied instead");
      assertEquals(await desk.evaluate("navigator.clipboard.readText()"), at, "the link alone");
      await plain.close();
    } finally {
      await browser?.close();
      await http?.stop();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
