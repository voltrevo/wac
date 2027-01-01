// test-lane: browser — drives Chromium through Playwright, which needs -A
// Two pages connected by `wac.webrtc`: `example/peerpage.wac` opened twice, one dialling and one answering, with this
// file carrying what each has to tell the other from one page to the other, as a server would.
//
// **Skipped loudly** when there is no browser, as `view_live.test.ts` is.

import { buildPage, serve, waitInPage, findChromium } from "./harness.ts";

function assertEquals<T>(got: T, want: T, msg?: string): void {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) throw new Error(`assertEquals failed${msg === undefined ? "" : ` — ${msg}`}\n  got:  ${a}\n  want: ${b}`);
}

const CHROMIUM = findChromium();
const cannotBecause = CHROMIUM.cannot;
if (cannotBecause !== "") console.warn(`SKIPPING the webrtc live test: ${cannotBecause}.`);

const lines = (id: string) => `[...document.querySelectorAll("#${id} > li")].map((e) => e.textContent)`;

for (const mode of [[], ["--in-page"]]) {
  Deno.test({
    name: `one page dials another, which answers${mode.length ? " — on the page's own thread" : " — in a worker"}`,
    ignore: cannotBecause !== "",
    sanitizeResources: false,
    sanitizeOps: false,
    fn: async () => {
      const { chromium } = await import("npm:playwright@1");
      const dir = await Deno.makeTempDir({ prefix: "web-webrtc-" });
      let browser;
      let http: { port: number; stop(): Promise<void> } | undefined;
      try {
        await buildPage("example/peerpage.wac", dir, ["--grant", "webrtc", ...mode]);
        const at = `http://127.0.0.1:${(http = serve(dir)).port}/`;
        browser = await chromium.launch({ executablePath: CHROMIUM.executablePath, args: ["--no-proxy-server"] });
        // A browser with none: the offer is answered, saying why, and not left waiting.
        const without = await browser.newPage();
        await without.addInitScript(() => { delete (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection; });
        await without.goto(`${at}#dial`, { waitUntil: "load" });
        await waitInPage(without, `document.getElementById("said")?.textContent.includes("RTCPeerConnection")
          || ${lines("said")}.some((s) => s.startsWith("offer failed"))`, null, { timeout: 30_000 });
        await without.close();
        // Each address as it is found, and then one description with all of them in it.
        for (const whole of ["", "-whole"]) {
          const caller = await browser.newPage(), called = await browser.newPage();
          await called.goto(`${at}#hear${whole}`, { waitUntil: "load" });
          await waitInPage(called, `document.querySelector("#said > li") !== null`, null, { timeout: 30_000 });
          await caller.goto(`${at}#dial${whole}`, { waitUntil: "load" });
          const carried = [0, 0], sides = [caller, called];
          const heard = `${lines("said")}.some((s) => s.startsWith("heard") || s.includes("failed"))`;
          const end = Date.now() + 30_000;
          while (!(await caller.evaluate(heard) && await called.evaluate(heard))) {
            if (Date.now() > end) {
              throw new Error(`not connected${whole}: ${JSON.stringify(await Promise.all(sides.map((p) => p.evaluate(`[${lines("said")}, ${lines("out")}.map((s) => s.split(" ")[0])]`))))}`);
            }
            for (const [i, from] of sides.entries()) {
              const said = await from.evaluate(lines("out")) as string[];
              for (; carried[i] < said.length; carried[i]++) {
                await sides[1 - i].evaluate(`(() => { const b = document.getElementById("box"); b.value = ${JSON.stringify(said[carried[i]])};
                                                       b.dispatchEvent(new Event("change", { bubbles: true })); })()`);
              }
            }
            await new Promise((r) => setTimeout(r, 50));
          }
          // The kind of address each end sees depends on which found the other first; that both name one does not.
          const plain = (s: string) => s.replace(/^route (host|prflx) (host|prflx) udp$/, "route found");
          const told = await Promise.all(sides.map(async (p) => (await p.evaluate(lines("said")) as string[]).map(plain)));
          assertEquals(told[0], ["route: not connected", "open", "route found", "heard hello yourself"], `the caller${whole}`);
          assertEquals(told[1], ["route: not connected", "channel talk", "open", "route found", "heard hello"], `the called${whole}`);
          const kinds = (await caller.evaluate(lines("out")) as string[]).map((s) => s.split(" ")[0]);
          if (whole) assertEquals(kinds, ["offer"], "one description, and no addresses beside it");
          else if (kinds[0] !== "offer" || !kinds.includes("candidate")) throw new Error(`an offer, then addresses: ${kinds}`);
          await caller.close();
          await called.close();
        }
      } finally {
        await browser?.close();
        await http?.stop();
        await Deno.remove(dir, { recursive: true });
      }
    },
  });
}
