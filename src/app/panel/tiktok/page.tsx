import { redirect } from "next/navigation";

export default function TiktokRedirectPage() {
  redirect("/panel/social?tab=video");
}
