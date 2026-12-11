# Design notes

Why the test works the way it does, and what was measured to settle it. How to build and run it is in
[AGENTS.md](../AGENTS.md).

## The browser tests

- **Several hosts per test, first answer wins.** One provider can be blocked or slow from a given network (Google
  from mainland China, DNSPod far from it), so every test asks hosts on more than one network at once and takes the
  first that answers; a test fails only when all of them do. `test/lib.test.mjs` checks every test has at least two.
- **The first answer includes DNS, TCP and TLS; the round trip is measured after.** Three more requests on the same
  connection give the round trip (the smallest of them). The first answer's time is what a visitor waits for a page;
  the round trip is what the network costs.
- **Large packets** are a 3.5 KB request to an IPv6-only host on a new connection: the request fills full-size
  packets on the way out, the server's TLS certificate on the way back. A broken path MTU passes small requests and
  loses large ones, which is how pages "hang".
- **The CSP's `connect-src` is `https:`** rather than a list of hosts: the no-DNS tests ask addresses like
  `[2606:4700:4700::1111]`, and a CSP has no syntax for an IPv6 literal.
- **IPv4 against IPv6** runs each network's two sides at the same moment, so they meet the same conditions; the
  verdict is the middle difference over the networks that answered both ways, so one odd network doesn't decide it.
- **A shared link never holds an address**, only which tests passed, their times and the IPv6 kind. A result
  comes from the visitor's own browser; addresses are personal and the link is meant to be posted.

## Checking the hosts

`scripts/verify.mjs` (weekly in GitHub Actions and by hand with `npm run verify`) checks that every host in
`src/probe.mjs` is still what its test needs: A/AAAA records over DNS over HTTPS, CORS, and an answer.

- **The IPv6 checks are skipped where there is no IPv6, and said to be skipped.** A machine without IPv6 can't
  check IPv6 hosts, and GitHub's hosted runners have none: before this, every v6 line was `ENETUNREACH` and the
  whole run was red for a reason that had nothing to do with the hosts (issue #104, 6). The script looks for a
  global unicast address (2000::/3, not 6to4 or Teredo) on the machine and one answer over IPv6 from Cloudflare,
  Google or DNSPod; without both, the IPv6 checks are skipped and counted as skipped, never as failures, and the
  summary says why. The v4 and dual-stack checks still run, and **every host's A/AAAA records are still looked up**,
  so a host that gains or loses an address family is still caught where it can be seen.
- **`--require-v6` where IPv6 is the point.** On a dual-stack machine it turns "no IPv6 here" into a failure, so a
  machine that was meant to check the IPv6 side can't go green after losing it.

## The server

The browser can't see its own TCP: the MSS its SYN offered, whether a Packet Too Big came back, how long it waited
before giving up on IPv6. The server sees those from the other end.

- **The MSS from the SYN itself**, with `TCP_SAVE_SYN` on the listener and `TCP_SAVED_SYN` per connection: no packet
  capture and no capability for this part. The path MTU is what the MSS implies (plus 40 bytes for IPv4, 60 for
  IPv6), or lower when the kernel's `TCP_INFO.tcpi_pmtu` says a Packet Too Big lowered it on the way.
- **The server's TLS handshake is the large packet.** Its certificate flight goes out in full-size segments, so a
  path that can't carry them stalls the handshake. A black hole is: the handshake never finished, segments were sent
  again and again, still unacknowledged, and no Packet Too Big lowered the path MTU. Linux's `tcp_mtu_probing` must
  stay off on the server, or the kernel would work around the very thing being measured.
- **A family that can't get through is asked about over the other one.** When the IPv6 handshake stalls, the page
  can't read the answer over IPv6, so it asks `/seen` over IPv4 with the IPv6 address the browser tests found. The
  reading holds only numbers about that connection, for a minute.
- **Happy Eyeballs without touching anything but its own port.** `he.` has both an A and an AAAA record, and the
  server's own nftables table drops every IPv6 SYN to that port, so the browser tries IPv6, hears nothing and falls
  back to IPv4. A packet socket sees the dropped SYNs anyway (packet taps run before netfilter's input hook), so
  the wait is the time from the first IPv6 SYN to the IPv4 one, both stamped on arrival at the server. The SYNs are
  matched to the visitor by the /64 its `/mss?t=<token>` came from over IPv6 just before: browsers use temporary
  addresses, but within one /64.
- **That wait is a demonstration, not a reading of the visitor's line** (measured 2026-11-24). Because the drop is
  ours, every client that tries IPv6 reports its own fallback timer: curl 185.7–202.3 ms over three runs from a
  mainland host with working IPv6 to Tokyo, its 200 ms default, regardless of the path. Behind a fake-IP tunnel it
  reports 2.9 ms or 0 ms, because the proxy opens the connection and the browser's fallback never runs. And for a
  visitor whose IPv6 dies before it reaches Tokyo — the common "IPv6 reaches mainland China only" case — the SYN never
  arrives, so the server reads 0 and cannot tell that the browser waited. The page therefore calls it a demo, says
  the number is the browser's own timer (about a quarter second), and does not grade it; the actionable facts are
  the reachability tests and the family the browser picks at the dual-stack name.
- **One request per connection**, HTTP/1.1 only: each test needs a new connection (a new SYN, a new handshake), and a
  connection reused from an earlier run would read the old one.
- **Nothing on disk, no access log**, every reading in memory for a minute at most: the readings exist to answer the
  page that asked, and the server sees visitors' addresses.

Measured when the server first ran (from a dual-stack VPS in Hong Kong, curl 7.74):

| Check | Result |
|---|---|
| `/mss` over IPv4 / IPv6 | MSS 1460 / 1440, path MTU 1500 both |
| `/he` with curl (falls back after 200 ms by default) | wait 199.1 ms, 1 IPv6 SYN |
| `/he` over IPv6 only | times out: the drop works |
| `/seen` over IPv4 for the same machine's IPv6 address | that connection's reading; an unknown address gives `seen: false` |
| A browser behind a fake-IP proxy (TUN mode) | MTU 1492 both families (the proxy's exit); Happy Eyeballs "went straight to IPv4", since the proxy, not the browser, opens the connection |

Not yet seen in the field: a Packet Too Big actually arriving, and a real black hole.

## Page speed

The home page's largest paint on phones is the visitor's IPv6 address, which exists only once its test answers;
the h1 paints with the first frame (about 1.1–1.3 s on a throttled phone). The rule followed: a result is never
moved, faked or shown early, and how a test measures doesn't change; the only thing that may shrink is the wait
before the measurement starts.

Measured on the live page, Playwright with a Pixel 7 profile, 150 ms RTT, 1.6 Mbps down, 4x CPU, cache off:

| Change | Largest paint, median |
|---|---|
| The address shown as soon as its test answers, not after its network and country are looked up (shipped) | 2248 → 1896 ms (5 and 7 runs) |
| `fetchpriority=high` on the two scripts | 20–40 ms, within noise (9 runs, twice) |
| Preloading the scripts from the head | nothing |
| Dropping the font preload | about 50 ms, but the first frame would show the fallback font and swap: not done |

The tests start about 950–1000 ms after navigation: about 400 ms is the response and the HTML, the rest the
scripts arriving and running. They don't wait for the stylesheet (it arrives first), so inlining the first screen's
styles wouldn't start them sooner. Placeholders sized like the result, or a larger first-screen element, only change
which element the metric counts; preconnecting to the test hosts or starting the tests earlier changes what they
measure. None of these was done.

### Drawing the result card first (2026-11-17)

The audit of 2026-11-17 (#128, item 1.4) asked whether drawing the result card's box before its numbers arrive would
lower the largest paint. The box is already drawn, and drawing it does not lower the metric:

- **Nothing waits for a test to be laid out.** The served HTML carries the score ring, the verdict's line, the
  problems line and both address rows at their final height, with a `.skl` bar where a value will come, and the IPv6
  row keeps two lines on phones (`curl https://ipv6.1ms.dog/zh-cn/ | grep -c 'class="skl"'` answers 2).
- **An empty placeholder is not a paint the metric counts.** Measured on the live page on 2026-11-17 with a Pixel 7
  profile (150 ms RTT, 1.6 Mbps down, 4× CPU), three runs: the only candidates were the h1 (5,460–5,880 px²,
  0.9–1.3 s) and the IPv6 address (11,096 px², 1.6–3.5 s). The address is the largest paint because it is the widest
  text on a phone, and it is the result.
- **On desktop the largest paint is the h1** (9,214 px², 0.54–0.62 s here; 2,072 ms at p75 in the field, on slower
  devices and networks). The address is smaller there and never a candidate, so the result card is not what holds
  desktop back.

Making the placeholder large enough to be counted, or shrinking the address under the h1, would only change which
element the metric counts; showing a value before its test answers would change what the test measures. Both are
refused above, and neither is done. The address's own test answering is the floor.

The shifts that remain on the same profile (CLS about 0.048) are the verdict and the problems line wrapping to a
second line, not the address filling in.

### The tooltip bubble as the largest paint (2026-11-26)

The audit of #146 (item 一.5) found that on desktop 13% of loads had the score box's tooltip bubble as the largest
contentful paint, at p75 14,700 ms. It is a real candidate, and it is not about how long the page takes.

- **A text is recorded at its first paint, and never reconsidered.** Chromium's `TextPaintTimingDetector` records a
  text's visual rectangle the first time it is painted, marks it `kPainted`, and later paints are skipped as
  previously reported; the largest-paint manager takes the record only if its mapped area is non-empty
  (`TextPaintTimingDetector::RecordAggregatedText`, `LargestContentfulPaintManager::OnPaintFinished`).
- **So the fix is to make the bubble's first paint an empty one.** A bubble that paints nothing until it is shown —
  created on demand, empty, `opacity: 0`, `display: none`, `visibility: hidden`, `content-visibility: hidden` or off
  the viewport — has no first paint until the reveal, and that paint is mapped to the whole 163×139 bubble
  (18,018 px², bigger than the 9,214 px² h1 on desktop): the bubble becomes the largest paint at the moment of the
  hover. Hiding it harder does not help; it is the missing paint that does.
- **The bubble is now in the HTML** (`div.tip.pre` with the score-box text, shrunk by `transform: scale(0)`) and so
  is painted with the page's first frame, at no area: its first paint is recorded as a non-candidate, and every
  reveal afterwards is only a repaint. Building it from a script is not enough — the scripts arrive after the first
  frame, so a visitor whose pointer is already on the score box when they run still gets the reveal as its first
  paint (measured: 1 of 6 runs).

Measured on the built page, Chromium 1255, 1280×800, 150 ms RTT, 1.6 Mbps down, 4× CPU, pointer moved onto the
score box 1.2 s after navigation, 6 runs per variant; "largest paint" is the final entry, px²:

| Bubble | Largest paint |
|---|---|
| created when first shown (before) | the bubble, 6/6 runs (1.4–1.8 s, 18,018 px²) |
| in the page from the start, empty | the bubble, 6/6 runs |
| hidden with `visibility` / `content-visibility` | the bubble, 6/6 runs |
| built by app.js, shrunk to nothing | the bubble, 1/6 runs (the race above) |
| in the HTML, shrunk to nothing (shipped) | the h1, 0/6 runs (9,214–10,101 px², 1.17–1.21 s) |

The fade-in stays, as an animation on `.tip.on`: the bubble has to be opaque at load for its first paint to happen,
so the transition cannot be on `opacity` any more.

The field still had the bubble as the largest paint in 2% of desktop loads on 2026-11-27 (p75 169 s). Those are page
instances loaded before the fix reached the Worker — deployed 2026-11-26 15:54 +0800, while the report's window
opens at 06:47 that day — and a tab that never reloads keeps its old bundle. Fresh loads measure 0/6, local and
live; a hover minutes after the load is what p75 169 s describes. It falls away as those tabs close.

### The result row as the largest paint (2026-11-27)

The audit of #147 (item 一.3) found that on phones 41% of the tool's page loads have the visitor's address (`#ip6`)
as the largest contentful paint, at p75 7,060 ms for that element against 3,364 ms for the tool's loads overall.

- **That number is the answer's arrival, not a slow first paint.** Measured on the live page (Pixel 7 profile,
  375×812, 150 ms RTT, 1.6 Mbps down, 4× CPU, four runs), the address's record is written in the same frame as the
  script fills the row — the fill at 1,781–2,826 ms, the record at 1,812–2,856 ms — and it is the last entry: the
  h1's 5,908 px² at 796–1,576 ms comes first, the address's 9,576 px² after. The address is 1.62× the h1's area, and
  it is the result.
- **An equal-height placeholder cannot make the first-screen text the largest paint.** The row already holds its
  height (the `.skl` bar; two lines on phones), and a bar is neither text nor an image, so the metric never counts
  it (2026-11-17, above). Made full-width and 1.5 em tall it changed nothing: the address was still the largest
  paint in 3 of 3 runs.
- **A painted placeholder is unreliable, and refused for the same reasons as before.** A word in the row at load
  (`正在测试…`, the live page's HTML rewritten in the response, 3 runs) left the address the largest paint in 2 of 3:
  the address arrives inside its own `<code>`, a separate text paint that is recorded again. Making it reliable
  would mean writing the address into the same text node, so the first-screen paint counted for the result would be
  something that is not it — the refusal of 2026-11-17. A word in the row would also hide it from the traffic
  report's `filledByScript()` (shell, 2026-11-23), which reads an empty `#ip6` as a result row.
- **The report already names the case.** `traffic.mjs` flags it as "the result row is the LCP on mobile (… filled
  by a script, not the first paint)" (#141 item 4). Keeping the two numbers apart in the report — the h1's p75
  beside the address's arrival — is a change to the report, not to the page.

### The stylesheet's place in the head (2026-12-11)

The audit of #177 (item 3) found the phone's first paint slow: on 26% of the tool's mobile loads the largest paint is
the h1, at p75 4,247 ms. It is not the tests: `#probs`, the problems line a script fills, was the largest paint on
19% of loads at p75 16,191 ms, and the hero is drawn before it.

- **The first paint waits for the stylesheet, and the stylesheet was at the end of the head.** Measured on the built
  page (375×667, Pixel profile, 400 ms RTT, 400 kbps down, 4× CPU, 3 runs), with the link after the SEO block and the
  JSON-LD (8.0 KB into the 27.4 KB page): first paint at 1,576–1,640 ms. Moved to the first bytes of the head, after
  the pre-paint script (1.3 KB in): 1,404–1,500 ms; at 150 ms RTT and 1.6 Mbps, 668–676 ms → 616–636 ms. The font
  preload sits beside the link and does not hold the paint (`font-display: swap`; giving it a lower priority changed
  nothing and was not kept).
- **Nothing is inlined.** The styles stay in `assets/app.<hash>.css`: the shell contract forbids inlining large
  blocks in the HTML (the shell parses every page and a free Worker request has 10 ms of CPU), and the page-size test
  holds the HTML under 60 KB for the same reason.
- **What remains is the network.** The built page is 27.4 KB raw (7.6 KB br); the live page is about 100 KB raw
  because the shell adds its bar and scripts to every tool page. On a 400 kbps line those bytes — not the render
  order — are what turn into seconds, and into the field's p75.
- **`#probs` is not the cause, and the hero already paints first.** Its `&nbsp;` is painted with the first frame, so
  the problems text the script writes later is not a new paint (measured: filled at 1.7–5.9 s and never a
  largest-paint candidate, though at 309×42 px it is larger than the address). It can be the largest paint only when
  the first paint happens after the fill — a tab not shown until then, which is what 16 s p75 on 19% of loads
  describes.

## The mainland-China view

The six tests ask hosts abroad, so a network whose IPv6 works in China and nowhere else looks to them — and to the
score — exactly like a network with no IPv6 at all. That is a common case on Chinese networks, and it is the one a
Chinese visitor acts on: sites in mainland China open, sites elsewhere don't. A second copy of the same server, in Shanghai, is
what tells the two apart.

- **Three names, one port.** `v4…` (A only) and `v6…` (AAAA only) say whether each family reaches a host in China;
  the dual-stack name says which family the browser actually picks for a Chinese site (the answer's `fam`), which is
  the consequence the visitor sees. The same `/mss` as in Tokyo answers all three, so it also gives each family's
  path MTU to China (PPPoE there often carries 1492, and this is where a wrong MTU shows up first).
- **No Happy Eyeballs drop there.** That test is a deliberate fault — the server drops IPv6 SYNs — and its point is
  how long the browser waits. On a node whose whole purpose is real reachability it would mix "we dropped your IPv6"
  into "your IPv6 doesn't reach China", so it stays in Tokyo. Without it the China node needs no nftables table, no
  packet socket and no capabilities.
- **The verdict follows what the pair shows.** When the China server answers over IPv6 and Tokyo's tests don't reach
  the world, the hero says IPv6 stops at the border instead of "no IPv6"; the IPv6 line says there is IPv6 with no
  address to show (no international host ever reported one). The score stays the six international checks — it is an
  international-readiness score, and a domestic-only network scores 0 on it — and the China card carries the
  explanation next to it.
- **It degrades on its own.** Each of the three rows fills when its answer comes in (6 s timeout, in parallel with
  everything else); if none answers, the card says the server in China didn't answer and Tokyo's verdict stands
  unchanged. Nothing about the visitor is inferred from a failure to reach the endpoint.

Measured when it went live (2026-11-23, from Tokyo): all three names answer in about 0.1 s with CORS for any origin,
`{"seen":true,"fam":4|6,"mss":…,"mtu":1464,…}`; and with Tokyo's international IPv6 tests blocked, the page shows
"IPv6 reaches mainland China only" in the hero and in the card, with the browser picking IPv4 for the dual-stack name.
