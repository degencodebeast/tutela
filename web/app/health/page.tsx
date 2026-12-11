import { redirect } from "next/navigation";
import { PageFrame } from "../PageFrame";
import { AddressForm } from "./AddressForm";

export const metadata = { title: "Check a loan" };

/** The form lands here; an address in the query moves to the address link. Without one, this is the empty state. */
export default async function HealthStart({ searchParams }: { searchParams: Promise<{ address?: string }> }) {
  const { address } = await searchParams;
  if (address?.trim()) redirect(`/health/${encodeURIComponent(address.trim())}`);
  return (
    <PageFrame current="health">
      <main className="t-main">
        <h1 className="t-h1">Check a loan</h1>
        <AddressForm />
      </main>
    </PageFrame>
  );
}
