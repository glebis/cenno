// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DevicesSection } from "./SettingsWindow";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

afterEach(cleanup);

const toggle = () => screen.getByRole("checkbox") as HTMLInputElement;

describe("DevicesSection", () => {
  it("is off by default, even with the device modes older versions saved", () => {
    render(<DevicesSection routing={{ iphone: "fallback" }} icloud onPatch={() => {}} />);
    expect(toggle().checked).toBe(false);
  });

  it("turns on with the master switch only", () => {
    const onPatch = vi.fn();
    render(<DevicesSection routing={{}} icloud onPatch={onPatch} />);
    fireEvent.click(toggle());
    expect(onPatch).toHaveBeenCalledWith({ enabled: true });
  });

  it("says so, and cannot be turned on, in a build without iCloud access", () => {
    render(<DevicesSection routing={{}} icloud={false} onPatch={() => {}} />);
    expect(toggle().disabled).toBe(true);
    expect(screen.getByText(/built without iCloud access/)).toBeTruthy();
  });

  it("can still be turned off in a build without iCloud access", () => {
    const onPatch = vi.fn();
    render(<DevicesSection routing={{ enabled: true }} icloud={false} onPatch={onPatch} />);
    fireEvent.click(toggle());
    expect(onPatch).toHaveBeenCalledWith({ enabled: false });
  });
});
