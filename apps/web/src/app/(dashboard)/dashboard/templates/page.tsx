import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** Email templates moved to Settings → Email & messages; keep old links working. */
export default function TemplatesPage() {
  redirect("/settings/email/templates");
}
