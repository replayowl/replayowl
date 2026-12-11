// Issues: errors and rage clicks grouped by fingerprint (see IssueSignal in shared/analyze.ts). The
// overview lists them for a period; ?fp=<fingerprint> shows one issue and the sessions it happened in,
// each linking to the replay at the moment it happened.

import type { IssueListItem, Issue, IssueOccurrence } from "../server/store.ts";
import { api, errorText } from "./api.ts";
import { issuesApi, issuesPage, listPage, replayPage, setupNav } from "./config.ts";
import { OWL_SVG, describeUA, h, relativeTime, svg } from "./util.ts";

const PLAY = '<svg viewBox="0 0 16 16"><path d="M3 1.5v13L14 8z"/></svg>';
const $ = (id: string) => document.getElementById(id)!;
const select = (id: string) => $(id) as HTMLSelectElement;

($("brand") as HTMLAnchorElement).prepend(svg(OWL_SVG));
($("brand") as HTMLAnchorElement).href = listPage;
setupNav();

const KIND: Record<string, [string, string]> = { error: ["Error", "tag red"], rage: ["Rage clicks", "tag amber"] };
const plural = (n: number, one: string, many = one + "s") => n.toLocaleString() + " " + (n === 1 ? one : many);
const when = (ts: number) => h("span", { class: "muted", title: new Date(ts).toLocaleString() }, relativeTime(ts));

function kindTag(kind: string) {
  const [label, cls] = KIND[kind] || [kind, "tag"];
  return h("span", { class: cls }, label);
}

function route() {
  const p = new URLSearchParams(location.search);
  const fp = p.get("fp");
  $("overview").hidden = !!fp;
  $("detail").hidden = !fp;
  if (fp) void showIssue(fp);
  else {
    select("q-days").value = p.get("days") || "7";
    select("q-kind").value = p.get("kind") || "";
    void showList();
  }
}

function go(params: URLSearchParams) {
  history.pushState(null, "", issuesPage + (params.toString() ? "?" + params : ""));
  route();
}

for (const id of ["q-days", "q-kind"]) {
  select(id).onchange = () => {
    const p = new URLSearchParams();
    if (select("q-days").value !== "7") p.set("days", select("q-days").value);
    if (select("q-kind").value) p.set("kind", select("q-kind").value);
    go(p);
  };
}
addEventListener("popstate", route);

let generation = 0;

async function showList() {
  const gen = ++generation;
  const box = $("issues");
  const p = new URLSearchParams({ days: select("q-days").value });
  if (select("q-kind").value) p.set("kind", select("q-kind").value);
  let issues: IssueListItem[];
  let since: number;
  try {
    const res = await api(issuesApi + "?" + p);
    if (!res.ok) throw new Error(await errorText(res));
    ({ issues, since } = (await res.json()) as { issues: IssueListItem[]; since: number });
  } catch (e) {
    if (gen !== generation) return;
    box.innerHTML = "";
    box.append(h("div", { class: "empty-panel" }, "Could not load issues. " + (e as Error).message));
    return;
  }
  if (gen !== generation) return;
  box.innerHTML = "";
  if (!issues.length) {
    box.append(
      h("div", { class: "empty" },
        h("h2", {}, "No issues in this period"),
        h("p", {}, "Console errors, uncaught errors and rage clicks in recorded sessions show up here, grouped so the same problem is one row."),
      ),
    );
    return;
  }
  box.append(h("div", { class: "irow head" }, h("span", {}, "Kind"), h("span", {}, "Issue"), h("span", { class: "num" }, "Sessions"), h("span", { class: "hide-sm num" }, "All time"), h("span", { class: "hide-sm" }, "Last seen"), h("span", { class: "hide-sm" }, "First seen")));
  for (const i of issues) {
    const isNew = i.firstSeen >= since;
    box.append(
      h("a", { class: "irow", href: issuesPage + "?fp=" + i.fingerprint, "data-fp": i.fingerprint },
        h("span", {}, kindTag(i.kind)),
        h("span", { class: "entry" }, h("b", { title: i.title }, i.title), h("small", {}, i.path || "Unknown page")),
        h("span", { class: "num" }, String(i.recentSessions)),
        h("span", { class: "hide-sm num muted" }, String(i.sessions)),
        h("span", { class: "hide-sm" }, when(i.lastSeen)),
        h("span", { class: "hide-sm" }, isNew ? h("span", { class: "tag plum", title: new Date(i.firstSeen).toLocaleString() }, "New") : when(i.firstSeen)),
      ),
    );
  }
}

async function showIssue(fp: string) {
  const gen = ++generation;
  ($("back") as HTMLAnchorElement).href = issuesPage;
  ($("d-list") as HTMLAnchorElement).href = listPage + "?issue=" + encodeURIComponent(fp);
  const occ = $("occurrences");
  occ.innerHTML = "";
  occ.append(h("div", { class: "empty-panel" }, "Loading sessions"));
  let issue: Issue;
  try {
    const res = await api(issuesApi + "/" + encodeURIComponent(fp));
    if (!res.ok) throw new Error(await errorText(res));
    issue = ((await res.json()) as { issue: Issue }).issue;
  } catch (e) {
    if (gen !== generation) return;
    $("d-title").textContent = "Issue unavailable";
    $("d-kind").replaceWith(h("span", { class: "tag", id: "d-kind" }));
    $("d-path").textContent = (e as Error).message;
    $("d-stats").innerHTML = "";
    occ.innerHTML = "";
    return;
  }
  if (gen !== generation) return;
  document.title = issue.title + " - Replayowl";
  const tag = kindTag(issue.kind);
  tag.id = "d-kind";
  $("d-kind").replaceWith(tag);
  $("d-title").textContent = issue.title;
  $("d-path").textContent = issue.path ? "First seen on " + issue.path : "";
  const stats = $("d-stats");
  stats.innerHTML = "";
  const stat = (k: string, v: Node | string) => stats.append(h("div", {}, h("dt", {}, k), h("dd", {}, v)));
  stat("Sessions", issue.sessions.toLocaleString());
  stat("Occurrences", issue.occurrences.toLocaleString());
  stat("First seen", new Date(issue.firstSeen).toLocaleString());
  stat("Last seen", new Date(issue.lastSeen).toLocaleString());
  await loadOccurrences(fp, null, gen);
}

async function loadOccurrences(fp: string, cursor: string | null, gen: number) {
  const occ = $("occurrences");
  const p = new URLSearchParams();
  if (cursor) p.set("cursor", cursor);
  let page: { sessions: IssueOccurrence[]; next: string | null };
  try {
    const res = await api(issuesApi + "/" + encodeURIComponent(fp) + "/sessions" + (p.toString() ? "?" + p : ""));
    if (!res.ok) throw new Error(await errorText(res));
    page = await res.json();
  } catch (e) {
    if (gen !== generation) return;
    occ.querySelector(".load-more")?.remove();
    occ.append(h("div", { class: "empty-panel" }, "Could not load sessions. " + (e as Error).message));
    return;
  }
  if (gen !== generation) return;
  if (!cursor) {
    occ.innerHTML = "";
    if (!page.sessions.length) {
      occ.append(h("div", { class: "empty-panel" }, "The sessions it happened in were deleted."));
      return;
    }
    occ.append(h("div", { class: "orow head" }, h("span"), h("span", {}, "Page"), h("span", { class: "hide-sm" }, "User"), h("span", {}, "When"), h("span", { class: "hide-sm" }, "Device"), h("span", { class: "hide-sm num" }, "Times")));
  }
  occ.querySelector(".load-more")?.remove();
  for (const o of page.sessions) {
    const s = o.session;
    occ.append(
      h("a", { class: "orow", href: replayPage(s.id) + "&at=" + o.ts, title: "Replay from just before it happened" },
        h("span", { class: "play-dot" }, svg(PLAY)),
        h("span", { class: "entry" }, h("b", {}, o.path || "Unknown page")),
        h("span", { class: "hide-sm muted" }, s.userIds.length ? s.userIds.join(", ") : "Anonymous"),
        when(o.ts),
        h("span", { class: "hide-sm muted" }, describeUA(s.ua)),
        h("span", { class: "hide-sm num muted" }, plural(o.occurrences, "time")),
      ),
    );
  }
  if (page.next) {
    const btn = h("button", { class: "btn", type: "button" }, "Load older sessions");
    const next = page.next;
    btn.onclick = () => {
      btn.disabled = true;
      void loadOccurrences(fp, next, generation);
    };
    occ.append(h("div", { class: "load-more" }, btn));
  }
}

route();
