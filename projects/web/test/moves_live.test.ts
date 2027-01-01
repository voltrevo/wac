// test-lane: browser — drives Chromium through Playwright, which needs -A
// A page that is slower than the pointer is told where the pointer is, not everywhere it was: `example/slowmoves.wac`
// takes 10 ms over each event, and is given two hundred moves at once, with a press and a lift among them.
import { buildPage, serve, waitInPage, findChromium } from "./harness.ts";

function assertEquals<T>(got: T, want: T, msg?: string): void {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) throw new Error(`assertEquals failed${msg === undefined ? "" : ` — ${msg}`}\n  got:  ${a}\n  want: ${b}`);
}

// Found by `harness.ts` `findChromium`, which launches it by executable (wac `issues/system/0452e`).
const CHROMIUM = findChromium();
const cannotBecause = CHROMIUM.cannot;
if (cannotBecause !== "") console.warn(`SKIPPING the moves live test: ${cannotBecause}.`);

Deno.test({
  name: "a slow page is given the newest of a pointer's moves, and every press and lift in its place",
  ignore: cannotBecause !== "",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { chromium } = await import("npm:playwright@1");
    const dir = await Deno.makeTempDir({ prefix: "web-moves-" });
    let browser;
    let http: { port: number; stop(): Promise<void> } | undefined;
    try {
      await buildPage("example/slowmoves.wac", dir);
      const port = (http = serve(dir)).port;
      browser = await chromium.launch({ executablePath: CHROMIUM.executablePath, args: ["--no-proxy-server"] });
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
      await waitInPage(page, "document.getElementById('pad') !== null", null, { timeout: 30_000 });
      // Two fingers by turns, 7 to the right of it: the one goes to 50 and presses, both go on to 100, and it lifts.
      await page.evaluate(`(() => {
        const pad = document.getElementById("pad"), left = pad.getBoundingClientRect().left;
        const say = (kind, pointerId, x) => pad.dispatchEvent(new PointerEvent(kind, { pointerId, clientX: left + x, clientY: 50, bubbles: true }));
        for (let x = 1; x <= 50; x++) { say("pointermove", 1, x); say("pointermove", 2, x + 7); }
        say("pointerdown", 1, 50);
        for (let x = 51; x <= 100; x++) { say("pointermove", 1, x); say("pointermove", 2, x + 7); }
        say("pointerup", 1, 100);
      })()`);
      await waitInPage(page, "document.getElementById('said').textContent.includes('pointerup')", null, { timeout: 10_000 });
      const said = (await page.evaluate("document.getElementById('said').textContent") as string).trim().split(" ");
      const down = said.indexOf("pointerdown");
      assertEquals(said.slice(down - 2, down), ["1:50", "2:57"], "where each finger was when the one pressed");
      assertEquals(said.slice(-3), ["1:100", "2:107", "pointerup"], "where each finger was when it lifted");
      // The first may have been on its way already, and a few more may be taken while the rest arrive.
      if (said.length > 20) throw new Error(`${said.length} events went through a page that takes 10 ms over each: ${said.join(" ")}`);
    } finally {
      await browser?.close();
      await http?.stop();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
