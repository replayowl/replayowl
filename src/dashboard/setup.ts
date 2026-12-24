// The empty state of a project: how to install the recorder, and a live check for the first recording.

import type { SessionSummary } from "../shared/protocol.ts";
import { api, errorText } from "./api.ts";
import { replayPage, sessionsApi } from "./config.ts";
import { guides, parseTag } from "./install.ts";
import { copyButton, h, hostOf, pathOf } from "./util.ts";
import { watchFirst } from "./watch.ts";

/** Time without a recording after which the list of usual causes opens by itself. */
const HELP_AFTER_MS = 60_000;

async function firstSession(): Promise<SessionSummary | null> {
  const res = await api(sessionsApi + "?limit=1");
  if (!res.ok) throw new Error(await errorText(res));
  return ((await res.json()) as { sessions: SessionSummary[] }).sessions[0] || null;
}

function platformPicker(snippet: string): HTMLElement {
  const all = guides(snippet);
  const steps = h("ul", { class: "setup-steps" });
  const code = h("code", {});
  const note = h("p", { class: "setup-note" });
  const seg = h("div", { class: "setup-platforms", role: "group", "aria-label": "Platform" });
  const show = (id: string) => {
    const g = all.find((x) => x.id === id)!;
    for (const b of seg.children) b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.id === id));
    steps.replaceChildren(...g.steps.map((s) => h("li", {}, s)));
    code.textContent = g.code;
    note.textContent = g.note || "";
    note.hidden = !g.note;
  };
  for (const g of all) {
    const b = h("button", { class: "btn", type: "button", "data-id": g.id }, g.name);
    b.onclick = () => show(g.id);
    seg.append(b);
  }
  show(all[0].id);
  return h("div", {}, seg, steps, h("pre", { class: "setup-code", tabindex: "0", "aria-label": "Code to paste" }, code), copyButton(() => code.textContent || "", "Copy code", "primary"), note);
}

function causes(snippet: string): HTMLDetailsElement {
  const tag = parseTag(snippet);
  const origin = new URL(tag.src, location.href).origin;
  const item = (title: string, ...body: (Node | string)[]) => h("li", {}, h("b", {}, title), " ", ...body);
  const c = (text: string) => h("code", {}, text);
  return h("details", { class: "setup-help" },
    h("summary", {}, "Nothing arriving? Check these"),
    h("ul", {},
      item("The page.", "On your site, open the page source and search for ", c("recorder.js"), ". If it is missing, the change is not published yet, or a cache still serves the old page."),
      item("An ad blocker.", "Ad blockers and privacy extensions can stop the recorder in your own browser. Turn them off for your site, or try a browser without extensions."),
      item("Content Security Policy.", "If your site sends one, add ", c(origin), " to both ", c("script-src"), " and ", c("connect-src"), ". A blocked script shows up as an error in the browser console."),
      item("A consent banner.", "If it holds back scripts, accept it first."),
      item("The domain.", "Nothing to set up: any domain works, and so does localhost."),
      tag.project
        ? item("The upload.", "In the browser's network panel, look for ", c("ingest"), ". 204 means it was recorded, 404 means the project key is not this one, 402 means this month's sessions are used up.")
        : item("The upload.", "In the browser's network panel, look for ", c("ingest"), ". 204 means it was recorded."),
    ),
  );
}

export interface Setup {
  element: HTMLElement;
  stop(): void;
}

/** `found` runs once, when the first recording is there; nothing is requested after that. */
export function setupGuide(snippet: string, found: (s: SessionSummary) => void): Setup {
  const title = h("b", {}, "Waiting for the first recording");
  const text = h("span", {}, "This page checks every few seconds while it is open.");
  const status = h("div", { class: "setup-status", role: "status" }, h("span", { class: "setup-dot", "aria-hidden": "true" }), h("div", {}, title, text));
  const help = causes(snippet);
  let helped = false;
  const stop = watchFirst<SessionSummary>({
    page: document,
    check: firstSession,
    found,
    waiting: (w) => {
      const line = w.error ? "The last check failed: " + w.error + " Trying again." : w.slow ? "This page checks every 30 seconds while it is open." : "This page checks every few seconds while it is open.";
      // Unchanged text is left alone, so screen readers do not repeat it.
      if (text.textContent !== line) text.textContent = line;
      if (w.waited >= HELP_AFTER_MS && !helped) {
        helped = true;
        help.open = true;
      }
    },
  });
  const step = (heading: string, ...body: Node[]) => h("li", {}, h("h3", {}, heading), ...body);
  const element = h("div", { class: "setup" },
    h("h2", {}, "Record your first session"),
    h("ol", { class: "setup-list" },
      step("Add the recorder to your site", platformPicker(snippet)),
      step("Visit your site", h("p", {}, "Open the published page in a normal browser tab, not in an editor preview, and click around for a few seconds.")),
      step("Watch it here", status, help),
    ),
  );
  return { element, stop };
}

/** Shown above the list after the guide saw the first recording arrive. */
export function firstRecording(s: SessionSummary): HTMLElement {
  return h("div", { class: "setup-done", role: "status" },
    h("div", {}, h("b", {}, "Your first recording is here"), h("span", {}, hostOf(s.firstUrl) + pathOf(s.firstUrl))),
    h("a", { class: "btn primary", href: replayPage(s.id) }, "Watch it"),
  );
}
