import { redirect } from "next/navigation";

export default function SosialStatusRedirectPage() {
  redirect("/panel/social?tab=status");
}
