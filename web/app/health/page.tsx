import { redirect } from "next/navigation";
import { SiteHeader } from "../SiteHeader";
import { AddressForm } from "./AddressForm";

/** The form lands here; an address in the query moves to the address link. Without one, this is the empty state. */
export default async function HealthStart({ searchParams }: { searchParams: Promise<{ address?: string }> }) {
  const { address } = await searchParams;
  if (address?.trim()) redirect(`/health/${encodeURIComponent(address.trim())}`);
  return (
    <div className="tutela">
      <SiteHeader />
      <main className="t-main">
        <AddressForm />
      </main>
    </div>
  );
}
