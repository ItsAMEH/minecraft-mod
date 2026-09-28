/** Root document layout shared by every App Router page. */
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "The Dungeon Master",
  description: "A persistent, open-ended tabletop role-playing platform.",
};

/**
 * Renders the document shell and global stylesheet around the active route.
 * @param children Rendered route content.
 * @returns Root HTML document.
 */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
