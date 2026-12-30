import { HeadContent, Scripts, createRootRoute } from "@tanstack/react-router";

import appCss from "../styles.css?url";

const FONTS_CSS =
  "https://fonts.googleapis.com/css2?family=Doto:wght@400;600;700&family=Space+Grotesk:wght@300;400;500;700&family=Space+Mono:wght@400;700&display=swap";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Run, Claude! Run!" },
      {
        name: "description",
        content: "A one-button endless runner. Jump the walls, dodge the 500s, mind your tokens.",
      },
    ],
    links: [
      // Linked here, not @import-ed from styles.css: an import only starts after that file arrives.
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: FONTS_CSS },
      { rel: "stylesheet", href: appCss },
      // The canvas asks for these only after hydration, so start them early.
      { rel: "preload", as: "image", href: "/spritesheet.png" },
      { rel: "preload", as: "image", href: "/coin.png" },
      { rel: "preload", as: "image", href: "/brick.png" },
      { rel: "manifest", href: "/manifest.json" },
    ],
  }),
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body className="font-sans antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
