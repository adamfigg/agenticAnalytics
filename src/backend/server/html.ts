// The few server-rendered pages (sign-in, account, Google connect) share one
// small, plain layout in HuMun's night palette.
export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function page(title: string, body: string, status = 200, headers: Record<string, string> = {}, wide = false): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — HuMun</title>
<style>body{font:16px/1.6 system-ui,sans-serif;background:#0A0D13;color:#E9E4D8;max-width:520px;margin:12vh auto;padding:0 20px}
h1{font-size:1.5rem;font-weight:600}p{color:#B9BFC9}a.b,button.b{display:block;width:100%;margin:10px 0;padding:14px 16px;border:1px solid #2A3244;border-radius:6px;background:none;color:#E9E4D8;text-decoration:none;font:inherit;text-align:left;cursor:pointer}
a.b:hover,button.b:hover{border-color:#8FB4FF}a.p,button.p{background:#E9E4D8;color:#0A0D13;text-align:center;font-weight:600}
label{display:block;margin:14px 0 6px;color:#B9BFC9;font-size:14px}input,select{width:100%;padding:12px;border-radius:6px;border:1px solid #2A3244;background:#10141D;color:#E9E4D8;font:inherit;font-size:16px}
input:focus,select:focus,a:focus-visible,button:focus-visible{outline:2px solid #8FB4FF;outline-offset:2px}
body.wide{max-width:960px;margin:6vh auto}h2{font-size:1.15rem;font-weight:600;margin:34px 0 10px}
.panel{background:#10141D;border:1px solid #1F2636;border-radius:10px;padding:18px 20px;margin:12px 0}
.head{font-size:1.25rem;font-weight:600;margin:0 0 6px;color:#E9E4D8}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:14px 0}
.kpi{background:#0A0D13;border:1px solid #1F2636;border-radius:8px;padding:12px 14px}.kpi b{display:block;font-size:1.6rem}
.up{color:#7BC49B}.down{color:#E37B7B}.flat{color:#8B94A3}
.bars{display:flex;align-items:flex-end;gap:4px;height:120px;margin-top:10px}.bars i{flex:1;background:#8FB4FF;border-radius:3px 3px 0 0;min-height:2px}
.bars i.y{background:#D9A05B}.axis{display:flex;justify-content:space-between;color:#8B94A3;font-size:13px;margin-top:6px}
table{width:100%;border-collapse:collapse;font-size:15px}td,th{padding:8px 4px;border-bottom:1px solid #1F2636;text-align:left}th{color:#8B94A3;font-weight:500}td.n,th.n{text-align:right}
pre{background:#0A0D13;border:1px solid #1F2636;border-radius:8px;padding:12px;overflow-x:auto;font-size:13px;color:#E9E4D8;white-space:pre-wrap;word-break:break-all}
textarea{width:100%;min-height:110px;padding:12px;border-radius:6px;border:1px solid #2A3244;background:#10141D;color:#E9E4D8;font:15px/1.5 ui-monospace,monospace}
.focus{background:#10141D;border:1px solid #1F2636;border-radius:14px;padding:22px 24px;margin:18px 0}
.eyebrow{margin:0;color:#D9A05B;font-size:14px}.lead{font-size:1.1rem;color:#E9E4D8;margin:6px 0 16px}
.primary{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.6fr);gap:20px;align-items:end;background:#0A0D13;border:1px solid #1F2636;border-radius:10px;padding:16px 18px}
.primary b{display:block;font-size:2.6rem;line-height:1.1;margin:4px 0}
@media(max-width:600px){.primary{grid-template-columns:minmax(0,1fr)}}
.bars.sm{height:80px;margin:0}.good{color:#7BC49B}.bad{color:#E37B7B}.muted{color:#8B94A3}
h3{font-size:1rem;font-weight:600;margin:22px 0 8px}
.goal{margin:14px 0 4px}.goalbar{position:relative;height:14px;background:#1F2636;border-radius:7px}.goalbar i{display:block;height:100%;background:#8FB4FF;border-radius:7px}.goalbar b{position:absolute;top:-4px;width:2px;height:22px;background:#D9A05B}
.steps{display:grid;gap:8px}.step{display:grid;grid-template-columns:minmax(0,9em) minmax(0,1fr) minmax(0,auto);gap:10px;align-items:center;font-size:14px}.track{height:10px;background:#1F2636;border-radius:5px;overflow:hidden}.track i{display:block;height:100%;background:#8FB4FF}
@media(max-width:600px){.step{grid-template-columns:minmax(0,1fr)}}
.todo{padding-left:1.3em;margin:0}.todo li{margin:8px 0;color:#E9E4D8}
.else{border-top:1px solid #1F2636;margin-top:8px;padding-top:4px;font-size:15px}.else ul{padding-left:1.2em;margin:8px 0}.else li{margin:4px 0}
.callout{border-color:#D9A05B}
fieldset{border:0;padding:0;margin:18px 0 0}legend{color:#E9E4D8;font-weight:600;margin-bottom:6px}
.opt{display:flex;gap:10px;align-items:center;margin:6px 0;padding:12px;border:1px solid #2A3244;border-radius:6px;color:#E9E4D8;cursor:pointer}.opt input{width:auto;accent-color:#8FB4FF}
a{color:#8FB4FF}
.leak{border-left:3px solid #E37B7B;padding-left:12px;border-radius:0}.win{border-left:3px solid #7BC49B;padding-left:12px;border-radius:0}
dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px}dt{color:#8B94A3}dd{margin:0}.err{color:#F09595}small{color:#8B94A3}</style></head><body${wide ? ' class="wide"' : ""}>${body}</body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } });
}

export function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { location, ...headers } });
}
