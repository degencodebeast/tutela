"use client";

import { useParams } from "next/navigation";
import { AddressForm } from "./AddressForm";

/** The address form for the loading page: it fills the box with the address of the link being read. */
export function LoadingAddressForm() {
  const params = useParams<{ address?: string }>();
  const raw = params?.address;
  let value = "";
  try {
    value = raw ? decodeURIComponent(raw) : "";
  } catch {
    value = "";
  }
  return <AddressForm defaultValue={value} bare />;
}
