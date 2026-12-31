// Step-by-step install guides, one per website builder, at /setup and
// /setup/<builder>. A signed-in client sees their own snippet filled in;
// anyone else sees where it goes. Menu names were checked against each
// builder's help pages in December 2026 — builders rename menus, so recheck
// them now and then.
import { esc } from "../server/html";

export interface Guide {
  id: string;
  name: string;
  /** One line under the name in the list. */
  blurb: string;
  /** Plain-English steps. `{SNIPPET}` marks where the snippet box goes. */
  steps: string[];
  /** How to count sales, bookings or leads on this builder. */
  wins: string[];
  notes?: string[];
}

export const GUIDES: Guide[] = [
  {
    id: "wordpress",
    name: "WordPress",
    blurb: "Including WooCommerce stores. Uses the free WPCode plugin.",
    steps: [
      "In your WordPress admin, go to <b>Plugins → Add New</b>, search for <b>WPCode</b>, then click <b>Install Now</b> and <b>Activate</b>.",
      "Go to <b>Code Snippets → Header &amp; Footer</b>.",
      "Paste this into the <b>Header</b> box:{SNIPPET}",
      "Click <b>Save Changes</b>. If you use a caching plugin, clear its cache.",
    ],
    wins: [
      "Forms and bookings: in HuMun, set your funnel's last page to the page people see after they send the form, like <code>/thank-you</code>.",
      "WooCommerce stores: the order page has the order number in its address, so set your funnel's last page to <code>/checkout/order-received/*</code>. The <code>*</code> counts every order.",
    ],
    notes: ["On WordPress.com (not self-hosted WordPress), adding plugins needs a paid plan that allows them."],
  },
  {
    id: "shopify",
    name: "Shopify",
    blurb: "Two pastes: one for page visits, one that counts every order.",
    steps: [
      "<b>Page visits.</b> In your Shopify admin, go to <b>Online Store → Themes</b>. Next to your live theme, open the <b>…</b> menu and choose <b>Edit code</b>.",
      "Under <b>Layout</b>, open <b>theme.liquid</b>. Find <code>&lt;/head&gt;</code> and paste this on the line just above it:{SNIPPET}",
      "Click <b>Save</b>.",
      "<b>Orders.</b> Shopify's checkout doesn't use your theme, so orders need a small pixel. Go to <b>Settings → Customer events</b>, type <b>HuMun</b> as the pixel name and click <b>Add pixel</b>.",
      "Under <b>Customer privacy</b>, set <b>Permission</b> to <b>Analytics</b> and <b>Data sale</b> to <b>Data collected does not qualify as data sale</b>. HuMun never sells data.",
      "Paste this into the <b>Code</b> box:{PIXEL}",
      "Click <b>Save</b>, then <b>Connect pixel</b>.",
    ],
    wins: ["The pixel counts every completed order automatically. You don't need to set a thank-you page."],
    notes: ["If you change themes later, paste the first snippet into the new theme's theme.liquid too. The order pixel doesn't need redoing."],
  },
  {
    id: "wix",
    name: "Wix",
    blurb: "Pasted once in Settings. Needs a published site on your own domain.",
    steps: [
      "In your Wix dashboard, go to <b>Settings</b>, then <b>Custom Code</b> under <b>Advanced</b>.",
      "Click <b>+ Add Custom Code</b> and paste this:{SNIPPET}",
      "Name it <b>HuMun</b>. Under <b>Add Code to Pages</b> choose <b>All pages</b> and <b>Load code on each new page</b>. Under <b>Place Code in</b> choose <b>Head</b>.",
      "Click <b>Apply</b>.",
    ],
    wins: [
      "Forms and bookings: set your funnel's last page to the page people land on afterwards, like <code>/thank-you</code>.",
      "Wix Stores: place a test order, copy the start of the address on the thank-you page, and set it as your funnel's last page with a <code>*</code> on the end, for example <code>/thank-you-page/*</code>.",
    ],
    notes: [
      "Wix only allows custom code on a published site with a connected domain, which usually means a paid plan.",
      "If you change your site's domain, Wix deletes custom code. Paste it again afterwards.",
    ],
  },
  {
    id: "squarespace",
    name: "Squarespace",
    blurb: "Pasted once in Code Injection. Needs a plan that includes it.",
    steps: [
      "In Squarespace, go to <b>Settings → Advanced → Code Injection</b>.",
      "Paste this into the <b>Header</b> box:{SNIPPET}",
      "Click <b>Save</b>.",
    ],
    wins: [
      "Forms and bookings: set your funnel's last page to the page people land on after submitting.",
      "Squarespace stores: if your plan shows an <b>Order Confirmation Page</b> box on the Code Injection page, paste the order snippet there:{CONVERT}",
    ],
    notes: [
      "Code Injection comes with the Core, Plus and Advanced plans (and the older Business and Commerce plans). It isn't on Basic or Personal.",
    ],
  },
  {
    id: "godaddy",
    name: "GoDaddy Website Builder",
    blurb: "GoDaddy doesn't allow site-wide code, so connect Google Analytics instead.",
    steps: [
      "GoDaddy's Website Builder only lets you add code inside one section of one page, which can't track your whole site. So for now, the best setup is through Google Analytics.",
      "In GoDaddy, open your site and go to <b>Settings</b>, where GoDaddy lets you add Google Analytics without code.",
      "Then, on your HuMun account page, click <b>Connect Google Analytics</b>.",
    ],
    wins: ["Texted questions work from your Google Analytics. Email us at info@humundata.com and we'll help set up your dashboard."],
  },
  {
    id: "other",
    name: "Any other site",
    blurb: "Webflow, Duda, a custom-built site, or anything else.",
    steps: [
      "Find where your site lets you add code to the <b>head</b> of every page. It's often called \"custom code\", \"header code\" or \"tracking code\". In Webflow it's under <b>Site settings → Custom code → Head code</b>.",
      "Paste this there:{SNIPPET}",
      "Publish your site.",
    ],
    wins: [
      "Set your funnel's last page to the page people see after buying, booking or sending a form. If that address has an order number in it, put a <code>*</code> at the end.",
      "Or, if your developer prefers, have them call <code>window.sba(\"convert\")</code> at the moment of a sale.",
    ],
  },
];

export function snippetFor(base: string, siteId: string): string {
  return `<script async src="${base}/track.js" data-site="${siteId}" data-endpoint="${base}"></script>`;
}

export function shopifyPixelFor(base: string, siteId: string): string {
  return `// HuMun: counts each completed order. No personal or order details are sent.
analytics.subscribe("checkout_completed", () => {
  fetch("${base}/api/ingest", {
    method: "POST",
    keepalive: true,
    body: JSON.stringify({ site_id: "${siteId}", events: [{ type: "convert", path: "/checkout/thank-you", seconds: 0 }] })
  });
});`;
}

export function convertSnippetFor(base: string, siteId: string): string {
  return `<script>fetch("${base}/api/ingest",{method:"POST",keepalive:true,body:JSON.stringify({site_id:"${siteId}",events:[{type:"convert",path:location.pathname,seconds:0}]})});</script>`;
}

const box = (code: string, label: string) => `<pre aria-label="${esc(label)}">${esc(code)}</pre>`;

export function renderGuide(g: Guide, base: string, siteId: string | null): string {
  const id = siteId ?? "YOUR-SITE-ID";
  const fill = (s: string) =>
    s
      .replace("{SNIPPET}", box(snippetFor(base, id), "Your HuMun snippet"))
      .replace("{PIXEL}", box(shopifyPixelFor(base, id), "Your HuMun Shopify order pixel"))
      .replace("{CONVERT}", box(convertSnippetFor(base, id), "Your HuMun order snippet"));
  return `<p><a href="/setup">← All website builders</a></p>
<h1>Install HuMun on ${esc(g.name)}</h1>
${siteId ? "<p>Your own snippet is filled in below. Copy it exactly as shown.</p>" : `<p>Sign in to see your own snippet here. <a href="/login">Sign in</a></p>`}
<ol class="todo">${g.steps.map((s) => `<li>${fill(s)}</li>`).join("")}</ol>
<h2>Counting your sales, bookings or leads</h2>
<ul>${g.wins.map((w) => `<li>${fill(w)}</li>`).join("")}</ul>
${g.notes?.length ? `<h2>Good to know</h2><ul>${g.notes.map((n) => `<li>${n}</li>`).join("")}</ul>` : ""}
<h2>Check it's working</h2>
<p>Open your site in a private browser window and click around for a minute. Then refresh your HuMun dashboard: the install box changes to "Your snippet is working".</p>
<p><small>Stuck? Email info@humundata.com and we'll set it up with you.</small></p>`;
}

export function renderGuideIndex(): string {
  return `<h1>Install HuMun on your site</h1><p>Pick the tool your website is built with. Each guide takes about five minutes.</p>
${GUIDES.map((g) => `<a class="b" href="/setup/${g.id}"><strong>${esc(g.name)}</strong><br><small>${esc(g.blurb)}</small></a>`).join("")}`;
}
