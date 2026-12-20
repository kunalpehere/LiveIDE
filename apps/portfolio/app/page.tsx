import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Footer } from "@/features/home/footer";
import { Header } from "@/features/home/header";
import { LandingContent } from "@/features/home/landing-content";

export default function PortfolioHome() {
  return (
    <>
      <Header actions={<Button asChild size="sm"><Link href="/demo">Try Live Demo</Link></Button>} />
      <main>
        <LandingContent portfolio actions={<Button asChild size="lg"><Link href="/demo">Try Live Demo</Link></Button>} />
      </main>
      <Footer />
    </>
  );
}
