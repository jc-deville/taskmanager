// The project brain screens: Projects (with facts and a diagram), Contacts and Log.
// index.html passes in its helpers: { el, api, toast, state, openItem, reload }.

export const LOG_KINDS = ["note", "call", "meeting", "decision", "email", "teams"];
export const NODE_KINDS = { box: "Box", generation: "Generation", storage: "Storage", switchgear: "Switchgear", load: "Load", grid: "Grid" };
const KIND_COLOR = { box: "#8a94a3", generation: "#c77d1a", storage: "#2f9e6b", switchgear: "#2457c5", load: "#b3261e", grid: "#7a52c7" };
const STATUS_COLOR = { active: "#2f9e6b", planned: "#2457c5", cancelled: "#8a94a3" };

let selectedProject = null; // project page id
let selectedContact = null;
const NS = "http://www.w3.org/2000/svg";

export async function renderBrain(tab, ctx) {
  const main = document.querySelector("#main");
  if (tab === "projects") return selectedProject ? projectDetail(main, ctx) : projectGrid(main, ctx);
  if (tab === "contacts") return contactsView(main, ctx);
  return logView(main, ctx);
}

const nameOf = (list, id) => list.find((x) => x.id === id)?.name ?? id;
const openCount = (ctx, name) => ctx.state.items.filter((i) => i.project === name && i.status !== "Done" && i.status !== "Inbox").length;

/* ---------- projects: dashboard grid ---------- */

async function projectGrid(main, ctx) {
  const { el, api } = ctx;
  const [pages, log] = await Promise.all([api("/pages"), api("/log")]);
  const cards = pages.map((p) => {
    const last = log.find((e) => e.project === p.name);
    const verify = p.facts.filter((f) => f.verify).length;
    return el("div", { className: "card pcard", onclick: () => { selectedProject = p.id; ctx.reload(); } },
      el("div", { className: "t" }, el("span", { className: "dot", style: `background:${STATUS_COLOR[p.status]}` }), p.name),
      el("div", { className: "meta" }, el("span", { className: "tag", textContent: p.status }), el("span", { textContent: `${openCount(ctx, p.name)} open tasks` }), p.contacts.length ? el("span", { textContent: `${p.contacts.length} contacts` }) : "", verify ? el("span", { className: "overdue", textContent: `${verify} to verify` }) : ""),
      el("div", { className: "preview" }, p.facts.slice(0, 4).map((f) => el("div", { textContent: `${f.k}: ${f.v}` }))),
      last ? el("div", { className: "meta", textContent: `Last: ${last.date} ${last.title}` }) : "");
  });
  const refresh = el("button", { className: "btn", textContent: "Refresh from board", title: "Ask Claude to propose contacts, log entries and facts from your board items and what the brain already holds", onclick: async (e) => {
    e.target.disabled = true; e.target.textContent = "Refreshing…";
    try { const r = await api("/brain/refresh", "POST"); ctx.toast(r.suggestions ? `${r.suggestions} suggestion${r.suggestions > 1 ? "s" : ""} in the AI suggestions panel` : "Nothing to add"); } catch (err) { ctx.toast(err.message); }
    ctx.reload();
  } });
  const add = el("button", { className: "btn primary", textContent: "+ New project", onclick: async () => {
    const name = prompt("Project name"); if (!name) return;
    const p = await api("/pages", "POST", { name }); selectedProject = p.id; ctx.reload();
  } });
  main.replaceChildren(el("div", { className: "row" }, el("strong", { textContent: "Projects" }), el("span", { className: "spacer" }), refresh, add),
    cards.length ? el("div", { className: "pgrid" }, cards) : el("div", { className: "empty", textContent: "No project pages yet. Add one, or ask Claude to seed them from your whiteboard photo." }));
}

/* ---------- project page ---------- */

async function projectDetail(main, ctx) {
  const { el, api, toast } = ctx;
  const [page, contacts, log] = await Promise.all([api("/pages/" + selectedProject).catch(() => null), api("/contacts"), api("/log")]);
  if (!page) { selectedProject = null; return projectGrid(main, ctx); }
  let facts = page.facts.map((f) => ({ ...f }));
  let linked = [...page.contacts];

  const name = el("input", { value: page.name, className: "wide" });
  const status = el("select", {}, ["active", "planned", "cancelled"].map((s) => el("option", { value: s, textContent: s, selected: s === page.status })));
  const notes = el("textarea", { value: page.body, placeholder: "Project notes in Markdown", style: "min-height:120px;width:100%" });

  const factsBox = el("div", { className: "facts" });
  const drawFacts = () => factsBox.replaceChildren(...facts.map((f, i) => el("div", { className: "row" },
    el("input", { value: f.k, placeholder: "Label", style: "width:30%", oninput: (e) => (f.k = e.target.value) }),
    el("input", { value: f.v, placeholder: "Value", style: "flex:1", oninput: (e) => (f.v = e.target.value) }),
    el("label", { title: "Mark as needing a check" }, el("input", { type: "checkbox", checked: !!f.verify, onchange: (e) => (f.verify = e.target.checked) }), " verify"),
    el("button", { className: "btn danger", textContent: "×", onclick: () => { facts.splice(i, 1); drawFacts(); } }))),
    el("button", { className: "btn", textContent: "+ Fact", onclick: () => { facts.push({ k: "", v: "" }); drawFacts(); } }));
  drawFacts();

  const contactsBox = el("div", { className: "row" });
  const drawContacts = () => {
    const free = contacts.filter((c) => !linked.includes(c.id));
    contactsBox.replaceChildren(...linked.map((id) => el("span", { className: "tag" }, nameOf(contacts, id), el("a", { href: "#", textContent: " ×", onclick: (e) => { e.preventDefault(); linked = linked.filter((x) => x !== id); drawContacts(); } }))),
      free.length ? el("select", { onchange: (e) => { if (e.target.value) { linked.push(e.target.value); drawContacts(); } } }, el("option", { value: "", textContent: "+ Add contact…" }), free.map((c) => el("option", { value: c.id, textContent: c.name }))) : "");
  };
  drawContacts();

  const save = async () => {
    await api("/pages/" + page.id, "PUT", { name: name.value, status: status.value, facts, contacts: linked, body: notes.value });
    toast("Saved"); ctx.reload();
  };

  const tasks = ctx.state.items.filter((i) => i.project === page.name && i.status !== "Done");
  const taskList = tasks.length ? tasks.map((i) => el("div", { className: "row" }, el("a", { href: "#", textContent: i.title, onclick: (e) => { e.preventDefault(); ctx.openItem(i.id); } }), el("span", { className: "tag", textContent: i.status }), i.due ? el("span", { className: "meta", textContent: i.due }) : "")) : [el("div", { className: "meta", textContent: "No open tasks for this project." })];

  const entries = log.filter((e) => e.project === page.name);
  const logBox = el("div");
  logBox.append(logForm(ctx, { project: page.name, contacts }), entryList(ctx, entries, contacts));

  const diagram = await diagramEditor(ctx, page.id);

  main.replaceChildren(el("div", { className: "brain" },
    el("div", { className: "row" }, el("a", { href: "#", textContent: "← All projects", onclick: (e) => { e.preventDefault(); selectedProject = null; ctx.reload(); } }), el("span", { className: "spacer" }),
      el("button", { className: "btn danger", textContent: "Delete page", onclick: async () => { if (!confirm("Delete this project page and its diagram? Tasks and log entries are kept.")) return; await api("/pages/" + page.id, "DELETE"); selectedProject = null; ctx.reload(); } }),
      el("button", { className: "btn primary", textContent: "Save", onclick: save })),
    el("div", { className: "row" }, name, status),
    section(ctx, "Facts", factsBox), section(ctx, "People", contactsBox), section(ctx, "Diagram", diagram),
    section(ctx, "Open tasks", ...taskList), section(ctx, "Calls, meetings and notes", logBox), section(ctx, "Notes", notes)));
}

const section = (ctx, title, ...kids) => ctx.el("section", { className: "bsec" }, ctx.el("h3", { textContent: title }), ...kids);

/* ---------- diagram editor (SVG; drag to move, Connect to link) ---------- */

async function diagramEditor(ctx, id) {
  const { el, api, toast } = ctx;
  const d = await api(`/pages/${id}/diagram`);
  let sel = null, connecting = false;
  const W = 130, H = 44;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "dia"); svg.setAttribute("viewBox", "0 0 900 420");
  const make = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); if (text !== undefined) n.textContent = text; return n; };
  const info = el("span", { className: "meta" });
  const kind = el("select", {}, Object.entries(NODE_KINDS).map(([k, v]) => el("option", { value: k, textContent: v })));

  const draw = () => {
    svg.replaceChildren(make("defs", {}), );
    const arrow = make("marker", { id: "arr", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto" });
    arrow.append(make("path", { d: "M0,0 L10,5 L0,10 z", fill: "currentColor" })); svg.firstChild.append(arrow);
    const byId = Object.fromEntries(d.nodes.map((n) => [n.id, n]));
    d.edges.forEach((e, i) => {
      const a = byId[e.from], b = byId[e.to];
      const x1 = a.x + W / 2, y1 = a.y + H / 2, x2 = b.x + W / 2, y2 = b.y + H / 2;
      const dx = x2 - x1, dy = y2 - y1, k = Math.min(Math.abs((W / 2) / (dx || 1e-9)), Math.abs((H / 2) / (dy || 1e-9)));
      const g = make("g", { class: "edge" });
      g.append(make("line", { x1: x1 + dx * k, y1: y1 + dy * k, x2: x2 - dx * k, y2: y2 - dy * k, "marker-end": "url(#arr)" }));
      if (e.label) g.append(make("text", { x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 4, "text-anchor": "middle" }, e.label));
      g.addEventListener("dblclick", () => { const l = prompt("Connection label (blank to keep, 'x' to delete)", e.label); if (l === "x") d.edges.splice(i, 1); else if (l !== null) e.label = l; draw(); });
      svg.append(g);
    });
    d.nodes.forEach((n) => {
      const g = make("g", { class: "node" + (sel === n.id ? " sel" : ""), transform: `translate(${n.x},${n.y})` });
      g.append(make("rect", { width: W, height: H, rx: 7, stroke: KIND_COLOR[n.kind] ?? KIND_COLOR.box }), make("text", { x: W / 2, y: H / 2 + 4, "text-anchor": "middle" }, n.label.length > 20 ? n.label.slice(0, 19) + "…" : n.label));
      g.addEventListener("pointerdown", (ev) => {
        if (connecting && sel && sel !== n.id) { if (!d.edges.some((e) => e.from === sel && e.to === n.id)) d.edges.push({ from: sel, to: n.id, label: "" }); connecting = false; info.textContent = ""; draw(); return; }
        sel = n.id; kind.value = n.kind;
        const p0 = pt(ev), ox = n.x - p0.x, oy = n.y - p0.y;
        const move = (e2) => { const p = pt(e2); n.x = Math.max(0, Math.min(900 - W, Math.round((p.x + ox) / 10) * 10)); n.y = Math.max(0, Math.min(420 - H, Math.round((p.y + oy) / 10) * 10)); g.setAttribute("transform", `translate(${n.x},${n.y})`); };
        const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); draw(); };
        addEventListener("pointermove", move); addEventListener("pointerup", up);
        draw();
      });
      g.addEventListener("dblclick", () => { const l = prompt("Label", n.label); if (l !== null) { n.label = l; draw(); } });
      svg.append(g);
    });
    if (!d.nodes.length) svg.append(make("text", { x: 450, y: 210, "text-anchor": "middle", class: "hint" }, "Empty diagram. Add boxes, drag them into place, then Connect them."));
  };
  const pt = (ev) => { const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; return p.matrixTransform(svg.getScreenCTM().inverse()); };
  svg.addEventListener("pointerdown", (ev) => { if (ev.target === svg) { sel = null; connecting = false; info.textContent = ""; draw(); } });

  const tool = (text, fn, cls = "") => el("button", { className: "btn " + cls, textContent: text, onclick: fn });
  const bar = el("div", { className: "row" },
    tool("+ Box", () => { const label = prompt("Label (for example 7 × generators)"); if (!label) return; const n = { id: "n" + Date.now().toString(36), label, kind: kind.value, x: 40 + (d.nodes.length % 6) * 140, y: 40 + Math.floor(d.nodes.length / 6) * 80 }; d.nodes.push(n); sel = n.id; draw(); }),
    kind,
    tool("Connect", () => { if (!sel) { info.textContent = "Select a box first, then Connect, then click the target."; return; } connecting = true; info.textContent = "Click the box to connect to…"; }),
    tool("Set kind", () => { const n = d.nodes.find((x) => x.id === sel); if (n) { n.kind = kind.value; draw(); } }),
    tool("Delete box", () => { if (!sel) return; d.nodes = d.nodes.filter((n) => n.id !== sel); d.edges = d.edges.filter((e) => e.from !== sel && e.to !== sel); sel = null; draw(); }, "danger"),
    el("span", { className: "spacer" }), info,
    tool("Save diagram", async () => { const saved = await api(`/pages/${id}/diagram`, "PUT", d); d.nodes = saved.nodes; d.edges = saved.edges; draw(); toast("Diagram saved"); }, "primary"));
  draw();
  return el("div", {}, bar, svg, el("div", { className: "meta", textContent: "Drag boxes to move. Double-click a box to rename, a line to label or delete it." }));
}

/* ---------- log ---------- */

function logForm(ctx, defaults) {
  const { el, api, toast } = ctx;
  const kind = el("select", {}, LOG_KINDS.map((k) => el("option", { value: k, textContent: k })));
  const title = el("input", { placeholder: "What happened (e.g. Call with …)", style: "flex:1;min-width:200px" });
  const date = el("input", { type: "date", value: new Date().toISOString().slice(0, 10) });
  const who = el("select", { multiple: true, size: 1, title: "Who was involved (hold Ctrl to pick several)" }, defaults.contacts.map((c) => el("option", { value: c.id, textContent: c.name })));
  const link = el("input", { placeholder: "Email / Teams / file link (optional)", style: "width:220px" });
  const body = el("textarea", { placeholder: "Notes, or paste the email / Teams text", style: "width:100%;min-height:70px" });
  const proj = defaults.project === undefined ? el("select", {}, el("option", { value: "", textContent: "No project" }), ctx.state.config.projects.map((p) => el("option", { value: p, textContent: p }))) : null;
  return el("div", { className: "logform" },
    el("div", { className: "row" }, kind, title, date, proj ?? ""), el("div", { className: "row" }, defaults.contacts.length ? who : "", link), body,
    el("button", { className: "btn primary", textContent: "Add to log", onclick: async () => {
      if (!title.value.trim()) return toast("Write a title first");
      await api("/log", "POST", { kind: kind.value, title: title.value, date: date.value, project: defaults.project ?? proj.value, contacts: [...who.selectedOptions].map((o) => o.value).concat(defaults.contact ? [defaults.contact] : []), link: link.value, body: body.value });
      ctx.reload();
    } }));
}

function entryList(ctx, entries, contacts) {
  const { el, api, toast } = ctx;
  if (!entries.length) return el("div", { className: "meta", textContent: "Nothing logged yet." });
  return el("div", {}, entries.map((e) => el("details", { className: "entry" },
    el("summary", {}, el("span", { className: "tag", textContent: e.kind }), ` ${e.date} · ${e.title}`, e.project ? el("span", { className: "meta", textContent: ` ${e.project}` }) : "", e.contacts.length ? el("span", { className: "meta", textContent: " · " + e.contacts.map((c) => nameOf(contacts, c)).join(", ") }) : ""),
    e.link ? el("div", {}, el("a", { href: /^https?:/i.test(e.link) ? e.link : "#", target: "_blank", rel: "noopener", textContent: e.link })) : "",
    el("div", { style: "white-space:pre-wrap", textContent: e.body }),
    el("button", { className: "btn danger", textContent: "Delete", onclick: async () => { if (!confirm("Delete this entry?")) return; await api("/log/" + e.id, "DELETE"); toast("Deleted"); ctx.reload(); } }))));
}

async function logView(main, ctx) {
  const { el, api } = ctx;
  const [log, contacts] = await Promise.all([api("/log"), api("/contacts")]);
  main.replaceChildren(el("div", { className: "brain" }, section(ctx, "Add to log", logForm(ctx, { contacts })), section(ctx, "Log", entryList(ctx, log, contacts))));
}

/* ---------- contacts ---------- */

async function contactsView(main, ctx) {
  const { el, api, toast } = ctx;
  const [contacts, pages] = await Promise.all([api("/contacts"), api("/pages")]);
  const listEl = el("ul", { className: "clist" }, contacts.map((c) => el("li", { className: c.id === selectedContact ? "on" : "", textContent: c.name + (c.org ? ` · ${c.org}` : ""), onclick: () => { selectedContact = c.id; ctx.reload(); } })));
  const add = el("button", { className: "btn primary", textContent: "+ New contact", onclick: async () => { const n = prompt("Name"); if (!n) return; const c = await api("/contacts", "POST", { name: n }); selectedContact = c.id; ctx.reload(); } });
  const pane = el("div", { className: "brain" });
  const c = contacts.find((x) => x.id === selectedContact);
  if (!c) pane.append(el("div", { className: "empty", textContent: "Pick a contact, or add one." }));
  else {
    const f = (label, key, type = "text") => el("label", { className: "field" }, el("span", { textContent: label }), el("input", { type, value: c[key] ?? "", oninput: (e) => (c[key] = e.target.value) }));
    const projs = el("div", { className: "row" }, pages.map((p) => el("label", { className: "tag" }, el("input", { type: "checkbox", checked: c.projects.includes(p.id), onchange: (e) => { c.projects = e.target.checked ? [...c.projects, p.id] : c.projects.filter((x) => x !== p.id); } }), " " + p.name)));
    const notes = el("textarea", { value: c.body, placeholder: "Notes about this person: preferences, history, what they own", style: "width:100%;min-height:140px", oninput: (e) => (c.body = e.target.value) });
    const items = ctx.state.items.filter((i) => (i.contacts ?? []).includes(c.id));
    const entries = await api("/log?contact=" + c.id);
    pane.append(
      el("div", { className: "row" }, el("strong", { textContent: c.name }), el("span", { className: "spacer" }),
        el("button", { className: "btn danger", textContent: "Delete", onclick: async () => { if (!confirm("Delete this contact? It is removed from projects, tasks and log entries.")) return; await api("/contacts/" + c.id, "DELETE"); selectedContact = null; ctx.reload(); } }),
        el("button", { className: "btn primary", textContent: "Save", onclick: async () => { await api("/contacts/" + c.id, "PUT", c); toast("Saved"); ctx.reload(); } })),
      el("div", { className: "fields" }, f("Name", "name"), f("Organisation", "org"), f("Role", "role"), f("Email", "email", "email"), f("Phone", "phone", "tel")),
      section(ctx, "Projects", projs),
      section(ctx, "Notes", notes),
      section(ctx, "Tasks", ...(items.length ? items.map((i) => el("div", { className: "row" }, el("a", { href: "#", textContent: i.title, onclick: (e) => { e.preventDefault(); ctx.openItem(i.id); } }), el("span", { className: "tag", textContent: i.status }))) : [el("div", { className: "meta", textContent: "No tasks tied to this contact. Open a task to add them." })])),
      section(ctx, "Log with this person", logForm(ctx, { contacts, contact: c.id }), entryList(ctx, entries, contacts)));
  }
  main.replaceChildren(el("div", { className: "files" }, el("div", {}, add, el("div", { style: "height:8px" }), listEl), pane));
}
