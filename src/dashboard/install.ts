// What to paste where, per platform, filled in from the recorder tag of this server or project. Only
// platforms the documentation covers (replayowl.com/integrations/).

export interface RecorderTag {
  src: string;
  endpoint: string;
  /** Null on a self-hosted server, which has a single project. */
  project: string | null;
}

export interface Guide {
  id: string;
  name: string;
  steps: string[];
  code: string;
  note?: string;
}

export function parseTag(tag: string): RecorderTag {
  const attr = (name: string) => new RegExp("\\s" + name + '="([^"]*)"').exec(tag)?.[1] ?? null;
  return { src: attr("src") || "", endpoint: attr("data-endpoint") || "", project: attr("data-project") };
}

export function guides(tag: string): Guide[] {
  const t = parseTag(tag);
  // One attribute per line, so narrow screens do not break inside a name.
  const lines = tag.replace(/ (?=data-|defer)/g, "\n  ");
  const next = [
    'import Script from "next/script";',
    "",
    "<Script",
    '  src="' + t.src + '"',
    '  data-endpoint="' + t.endpoint + '"',
    ...(t.project ? ['  data-project="' + t.project + '"'] : []),
    '  strategy="afterInteractive"',
    "/>",
  ].join("\n");
  const nuxt = [
    "export default defineNuxtPlugin(() => {",
    '  const s = document.createElement("script");',
    '  s.src = "' + t.src + '";',
    '  s.dataset.endpoint = "' + t.endpoint + '";',
    ...(t.project ? ['  s.dataset.project = "' + t.project + '";'] : []),
    "  document.head.appendChild(s);",
    "});",
  ].join("\n");
  return [
    { id: "html", name: "Any site", steps: ["Paste this just before </head> on every page you want to record.", "Publish the change."], code: lines },
    {
      id: "next", name: "Next.js", code: next,
      steps: ["App Router: put the import at the top of app/layout.tsx and the <Script> inside <body>, after {children}.", "Pages Router: put both in pages/_app.tsx, next to <Component {...pageProps} />.", "Deploy."],
    },
    { id: "vite", name: "React or Vue (Vite)", steps: ["Paste this into index.html, just before </head>.", "Build and deploy."], code: lines },
    { id: "nuxt", name: "Nuxt", steps: ["Create plugins/replayowl.client.ts with this code. The .client part makes it run only in the browser.", "Build and deploy."], code: nuxt },
    {
      id: "wordpress", name: "WordPress", code: lines,
      steps: ["In a plugin that inserts headers and footers, paste this into the header section and save.", "Clear the page cache if the site uses a caching plugin."],
    },
    {
      id: "shopify", name: "Shopify", code: lines,
      steps: ["In Shopify admin, open Online Store, then Themes. In the menu of your current theme, choose Edit code.", "Open layout/theme.liquid, paste this just before </head> and save."],
      note: "Shopify's checkout does not use your theme, so it is not recorded.",
    },
  ];
}
