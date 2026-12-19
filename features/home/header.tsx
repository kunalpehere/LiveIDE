import { ThemeToggle } from "@/components/ui/toggle-theme";
import { Code2 } from "lucide-react";
import Link from "next/link";
import { LandingAuthActions } from "./landing-auth-actions";

const navigation = [
  { href: "#capabilities", label: "Capabilities" },
  { href: "#architecture", label: "Architecture" },
];

export function Header() {
  return (
    <header className="sticky top-0 z-50 border-b bg-background/85 backdrop-blur-xl supports-[backdrop-filter]:bg-background/75">
      <div className="mx-auto grid max-w-7xl grid-cols-[1fr_auto] items-center gap-x-3 px-4 sm:px-6 md:grid-cols-[auto_1fr_auto] md:gap-x-8 lg:px-8">
        <Link href="/" className="flex h-14 w-fit items-center gap-2.5 md:h-16" aria-label="LiveIDE home">
          <span className="grid size-8 place-items-center rounded-md bg-primary text-primary-foreground shadow-xs">
            <Code2 className="size-4.5" />
          </span>
          <span className="text-sm font-semibold tracking-tight">LiveIDE</span>
        </Link>
        <div className="flex items-center justify-self-end gap-2 md:col-start-3 md:row-start-1">
          <ThemeToggle />
          <LandingAuthActions placement="header" />
        </div>
        <nav className="col-span-full flex min-h-9 items-center gap-5 border-t md:col-span-1 md:col-start-2 md:row-start-1 md:gap-6 md:border-0" aria-label="Main navigation">
          {navigation.map((item) => (
            <Link key={item.href} href={item.href} className="inline-flex min-h-9 items-center text-sm text-muted-foreground transition-colors hover:text-foreground">
              {item.label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
