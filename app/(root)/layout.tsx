
import  {Footer}  from "@/features/home/footer";
import  {Header}  from "@/features/home/header";
import type { Metadata } from "next";
import { LandingAuthActions } from "@/features/home/landing-auth-actions";

export const metadata: Metadata = {
    title: {
        template: "%s | LiveIDE",
        default: "LiveIDE — Collaborative Browser IDE",
    },
};

export default function HomeLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    return (
        <div className="min-h-screen bg-background">
            <Header actions={<LandingAuthActions placement="header" />} />
            <main>{children}</main>
            <Footer />
        </div>
    );
}
