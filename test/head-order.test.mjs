// The stylesheet must be found as early as the browser can: the first paint waits for it, and every byte the preload
// scanner reads before it delays the request (#177 item 3). Measured on the built page, 375×667 Pixel profile,
// 400 ms RTT / 400 kbps / 4× CPU: 1,576–1,640 ms with the link after the SEO block and the JSON-LD (8.0 KB into the
// page), 1,404–1,500 ms with it after the pre-paint script (1.3 KB in); at 150 ms RTT / 1.6 Mbps, 668–676 → 616–636 ms.
// It is not inlined: the shell contract forbids large blocks in the HTML, and the shell-contract test keeps the page
// under 60 KB (docs/design.md, "The stylesheet's place in the head").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [tpl, html] = await Promise.all(
  ["../src/page.html", "../public/zh-cn/index.html"].map(f => readFile(new URL(f, import.meta.url), "utf8")));

test("the stylesheet comes first in the head, and the styles are not inlined", () => {
  const at = tpl.indexOf('<link rel="stylesheet"');
  assert.ok(at > 0, "the template must link the stylesheet");
  assert.ok(at < tpl.indexOf('<meta name="viewport"'), "the link must come before the viewport and the SEO block");
  assert.ok(at < tpl.indexOf("{{head}}"), "the link must come before the SEO block");
  const h = html.indexOf('<link rel="stylesheet"');
  assert.ok(h > 0 && h < html.indexOf("<title>"), "built: the stylesheet before the title");
  assert.ok(h < html.indexOf('<script type="application/ld+json">'), "built: the stylesheet before the JSON-LD");
  assert.ok(h < 3000, "built: within the first bytes of the head");
  assert.doesNotMatch(html, /<style>/, "the styles must not be inlined in the HTML (shell contract)");
});
