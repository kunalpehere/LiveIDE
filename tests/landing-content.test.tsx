// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Home from "@/app/(root)/page";
import { LandingContent } from "@/features/home/landing-content";

vi.mock("@/features/home/landing-auth-actions", () => ({
  LandingAuthActions: () => <a href="/auth/sign-in">Sign in</a>,
}));
afterEach(cleanup);

it("keeps the complete application's auth actions and collaborative landing copy", () => {
  render(<Home />);
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/auth/sign-in");
  expect(screen.getByRole("link", { name: "Explore capabilities" })).toHaveAttribute("href", "#capabilities");
  expect(screen.getByText("Role-based sharing")).toBeVisible();
  expect(screen.queryByText(/without accounts, cloud sync/)).not.toBeInTheDocument();
});

it("shows demo storage and feature limitations only in the portfolio presentation", () => {
  render(<LandingContent portfolio actions={<a href="/demo">Try Live Demo</a>} />);
  expect(screen.getByRole("link", { name: "Try Live Demo" })).toHaveAttribute("href", "/demo");
  expect(screen.getByRole("link", { name: "Full application on GitHub" })).toHaveAttribute("href", "https://github.com/kunalpehere/LiveIDE");
  expect(screen.getByText(/Save files locally when browser storage is available/)).toBeVisible();
  expect(screen.getByText(/without accounts, cloud sync, live collaboration or hosted AI/)).toBeVisible();
});
