import { LandingAuthActions } from "@/features/home/landing-auth-actions";
import { LandingContent } from "@/features/home/landing-content";

export default function Home() {
  return <LandingContent actions={<LandingAuthActions placement="hero" />} />;
}
