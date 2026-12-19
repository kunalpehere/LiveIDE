"use client";

import { Button } from "@/components/ui/button";
import { ArrowRight } from "lucide-react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import UserButton from "../auth/components/user-button";

export function LandingAuthActions({ placement }: { placement: "header" | "hero" }) {
  // RootLayout seeds the provider with the request session before hydration.
  const { status } = useSession();
  if (status === "loading") return null;

  const signedIn = status === "authenticated";
  const href = signedIn ? "/dashboard" : "/auth/sign-in";
  const label = signedIn ? "Open workspace" : "Get started";

  if (placement === "hero") {
    return (
      <Button asChild variant="brand" size="lg" className="h-11 px-5">
        <Link href={href}>
          {label}
          <ArrowRight />
        </Link>
      </Button>
    );
  }

  return (
    <>
      {signedIn ? (
        <>
          <Button asChild variant="brand" size="sm">
            <Link href={href}>Dashboard</Link>
          </Button>
          <div className="border-l pl-2">
            <UserButton />
          </div>
        </>
      ) : (
        <>
          <Button asChild variant="ghost" size="sm">
            <Link href={href}>Sign in</Link>
          </Button>
          <Button asChild variant="brand" size="sm" className="hidden sm:inline-flex">
            <Link href={href}>{label}</Link>
          </Button>
        </>
      )}
    </>
  );
}
