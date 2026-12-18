// The few server-rendered pages (sign-in, account, Google connect) share one
// small, plain layout in HuMun's night palette.
export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function page(title: string, body: string, status = 200, headers: Record<string, string> = {}): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — HuMun</title>
<style>body{font:16px/1.6 system-ui,sans-serif;background:#0A0D13;color:#E9E4D8;max-width:520px;margin:12vh auto;padding:0 20px}
h1{font-size:1.5rem;font-weight:600}p{color:#B9BFC9}a.b,button.b{display:block;width:100%;margin:10px 0;padding:14px 16px;border:1px solid #2A3244;border-radius:6px;background:none;color:#E9E4D8;text-decoration:none;font:inherit;text-align:left;cursor:pointer}
a.b:hover,button.b:hover{border-color:#8FB4FF}a.p,button.p{background:#E9E4D8;color:#0A0D13;text-align:center;font-weight:600}
label{display:block;margin:14px 0 6px;color:#B9BFC9;font-size:14px}input,select{width:100%;padding:12px;border-radius:6px;border:1px solid #2A3244;background:#10141D;color:#E9E4D8;font:inherit;font-size:16px}
input:focus,select:focus,a:focus-visible,button:focus-visible{outline:2px solid #8FB4FF;outline-offset:2px}
dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px}dt{color:#8B94A3}dd{margin:0}.err{color:#F09595}small{color:#8B94A3}</style></head><body>${body}</body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } });
}

export function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { location, ...headers } });
}
