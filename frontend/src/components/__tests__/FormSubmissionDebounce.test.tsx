/**
 * Form submission debounce (#1668): rapid repeat submits must not create
 * duplicates, the submit button is disabled with a spinner while a
 * submission is in flight, and it is re-enabled after success or error.
 */
import { render, screen, fireEvent, waitFor, act, renderHook } from "@testing-library/react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import "@testing-library/jest-dom";
import { useSubmitGuard } from "../../hooks/useSubmitGuard";
import { ActivityFeed } from "../ActivityFeed";
import { CommunityForum } from "../CommunityForum";
import { UserProfile } from "../UserProfile";
import { ExperimentDashboard } from "../ExperimentDashboard";
import DocumentManager from "../DocumentManager";
import { useSocialStore } from "../../store/socialStore";

const WALLET_ADDR = "GALAXY1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZAAAA";

/** Fire two submit events back-to-back, as rapid clicks / Enter presses do. */
function doubleSubmit(form: HTMLFormElement) {
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("useSubmitGuard", () => {
  it("drops duplicate submissions while one is in flight and re-enables after success", async () => {
    const { result } = renderHook(() => useSubmitGuard());
    let resolveSubmit!: () => void;
    const submit = vi.fn(
      () => new Promise<void>((resolve) => { resolveSubmit = resolve; }),
    );

    let first!: Promise<boolean>;
    act(() => {
      first = result.current.runSubmit(submit);
    });
    expect(result.current.isSubmitting).toBe(true);

    // Second submit while the first is still pending: dropped, not queued.
    await act(async () => {
      await expect(result.current.runSubmit(submit)).resolves.toBe(false);
    });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(result.current.isSubmitting).toBe(true);

    await act(async () => {
      resolveSubmit();
      await expect(first).resolves.toBe(true);
    });
    expect(result.current.isSubmitting).toBe(false);

    // Guard is released, so a later submission runs normally.
    await act(async () => {
      await expect(result.current.runSubmit(async () => {})).resolves.toBe(true);
    });
  });

  it("re-enables after an error and propagates it", async () => {
    const { result } = renderHook(() => useSubmitGuard());

    await act(async () => {
      await expect(
        result.current.runSubmit(async () => {
          throw new Error("network down");
        }),
      ).rejects.toThrow("network down");
    });
    expect(result.current.isSubmitting).toBe(false);
  });
});

describe("form components do not submit twice (#1668)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.alert = vi.fn();
  });

  it("ActivityFeed: double submit posts a single update", async () => {
    render(<ActivityFeed walletAddress={WALLET_ADDR} />);
    const before = useSocialStore.getState().feedItems.length;

    const textarea = screen.getByPlaceholderText(/Share a milestone/i);
    fireEvent.change(textarea, { target: { value: "Debounce check update" } });

    const form = textarea.closest("form")!;
    doubleSubmit(form);

    await waitFor(() => {
      expect(useSocialStore.getState().feedItems.length).toBe(before + 1);
    });
    expect(screen.getAllByText("Debounce check update")).toHaveLength(1);
    // Button re-enabled once the submission settles (content cleared, so
    // it is disabled only by the empty-composer rule, not aria-busy).
    const postBtn = screen.getByRole("button", { name: /Post Update/i });
    expect(postBtn).toHaveAttribute("aria-busy", "false");
  });

  it("CommunityForum: double submit publishes a single topic", async () => {
    render(<CommunityForum walletAddress={WALLET_ADDR} />);
    const before = useSocialStore.getState().forumPosts.length;

    fireEvent.click(screen.getByRole("button", { name: "+ New Topic" }));
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Debounce check topic" },
    });
    fireEvent.change(screen.getByLabelText("Content"), {
      target: { value: "Only one of these should exist." },
    });

    const submitBtn = screen.getByRole("button", { name: /Publish Topic/i });
    doubleSubmit(submitBtn.closest("form")!);

    await waitFor(() => {
      expect(useSocialStore.getState().forumPosts.length).toBe(before + 1);
    });
    expect(screen.getAllByText("Debounce check topic")).toHaveLength(1);
  });

  it("UserProfile: double submit saves the profile once", async () => {
    const upsertProfile = vi.fn();
    useSocialStore.setState({ upsertProfile });
    render(<UserProfile walletAddress={WALLET_ADDR} targetAddress={WALLET_ADDR} />);

    fireEvent.click(screen.getByRole("button", { name: /Edit Profile/i }));
    fireEvent.change(screen.getByLabelText("Display Name"), {
      target: { value: "Debounce Check Name" },
    });

    const saveBtn = screen.getByRole("button", { name: /Save Changes/i });
    doubleSubmit(saveBtn.closest("form")!);

    await waitFor(() => {
      expect(upsertProfile).toHaveBeenCalledTimes(1);
    });
  });

  it("ExperimentDashboard: double submit creates a single experiment", async () => {
    const onExperimentCreated = vi.fn();
    const { container } = render(
      <ExperimentDashboard onExperimentCreated={onExperimentCreated} />,
    );

    const form = container.querySelector("form")!;
    const inputs = form.querySelectorAll("input");
    fireEvent.change(inputs[0], { target: { value: "Debounce Experiment" } });
    fireEvent.change(inputs[1], { target: { value: "debounce-flag" } });

    doubleSubmit(form);

    await waitFor(() => {
      expect(onExperimentCreated).toHaveBeenCalledTimes(1);
    });
    const submitBtn = screen.getByRole("button", { name: /Create Experiment/i });
    await waitFor(() => {
      expect(submitBtn).not.toBeDisabled();
      expect(submitBtn).toHaveAttribute("aria-busy", "false");
    });
  });
});

describe("DocumentManager async forms (#1668)", () => {
  const MOCK_DOC = {
    id: "doc_test_1",
    title: "Master Royalty Agreement 2026",
    doc_type: "contract",
    owner_address: "GAOWNER123",
    contract_id: "C_ROYALTY_01",
    description: "Music royalty distribution contract",
    current_version: 1,
    current_cid: "QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco",
    signature_status: "pending",
    tags: ["legal"],
    created_at: 1774900000000,
    updated_at: 1774900000000,
    gatewayUrl: "https://ipfs.io/ipfs/QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco",
    signatures: [],
    permissionsCount: 0,
  };

  function mockFetch(pending: { urlIncludes: string }) {
    let resolvePending!: (value: unknown) => void;
    const pendingPromise = new Promise((resolve) => { resolvePending = resolve; });
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url.includes(pending.urlIncludes)) {
        return pendingPromise;
      }
      if (url.includes("/documents/doc_test_1")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: { ...MOCK_DOC, versions: [], permissions: [], signatures: [] },
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({ success: true, data: { documents: [MOCK_DOC] } }),
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return { fetchMock, resolvePending };
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    window.alert = vi.fn();
    if (!File.prototype.text) {
      File.prototype.text = function () {
        return Promise.resolve("test file content");
      };
    }
  });

  it("share: button disabled with spinner in flight, duplicate submit ignored, re-enabled after success", async () => {
    const { fetchMock, resolvePending } = mockFetch({ urlIncludes: "/share" });
    render(<DocumentManager currentUserAddress="GAOWNER123" />);

    await waitFor(() => {
      expect(screen.getByTestId("share-btn-doc_test_1")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("share-btn-doc_test_1"));
    fireEvent.change(screen.getByTestId("input-share-address"), {
      target: { value: "GANEWCOLLABORATOR123" },
    });

    const grantBtn = screen.getByTestId("submit-share-btn");
    doubleSubmit(grantBtn.closest("form")!);

    // Disabled immediately, spinner + aria-busy while the request pends.
    await waitFor(() => {
      expect(grantBtn).toBeDisabled();
    });
    expect(grantBtn).toHaveAttribute("aria-busy", "true");
    expect(grantBtn.querySelector(".btn-spinner")).not.toBeNull();
    expect(grantBtn).toHaveTextContent(/Granting/);

    const sharePosts = fetchMock.mock.calls.filter(
      ([url, init]) =>
        typeof url === "string" && url.includes("/share") && init?.method === "POST",
    );
    expect(sharePosts).toHaveLength(1);

    await act(async () => {
      resolvePending({
        ok: true,
        json: () => Promise.resolve({ success: true, data: {} }),
      });
    });

    await waitFor(() => {
      expect(grantBtn).not.toBeDisabled();
      expect(grantBtn).toHaveAttribute("aria-busy", "false");
      expect(grantBtn).toHaveTextContent(/^Grant$/);
    });
  });

  it("upload: duplicate submit sends a single POST while in flight", async () => {
    const { fetchMock, resolvePending } = mockFetch({ urlIncludes: "/documents" });
    render(<DocumentManager currentUserAddress="GAOWNER123" />);

    fireEvent.click(screen.getByTestId("upload-doc-btn"));
    fireEvent.change(screen.getByTestId("input-doc-title"), {
      target: { value: "Debounce Upload" },
    });
    const file = new File(["terms"], "license.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByTestId("input-doc-file"), {
      target: { files: [file] },
    });

    const submitBtn = screen.getByTestId("submit-upload-btn");
    doubleSubmit(submitBtn.closest("form")!);

    await waitFor(() => {
      expect(submitBtn).toBeDisabled();
      expect(submitBtn).toHaveAttribute("aria-busy", "true");
      expect(submitBtn.querySelector(".btn-spinner")).not.toBeNull();
    });

    const uploadPosts = fetchMock.mock.calls.filter(
      ([url, init]) =>
        typeof url === "string" &&
        url.endsWith("/documents") &&
        init?.method === "POST",
    );
    expect(uploadPosts).toHaveLength(1);

    await act(async () => {
      resolvePending({
        ok: true,
        json: () => Promise.resolve({ success: true, data: {} }),
      });
    });

    // Success closes the modal; no second upload was ever sent.
    await waitFor(() => {
      expect(screen.queryByTestId("upload-modal")).not.toBeInTheDocument();
    });
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          typeof url === "string" &&
          url.endsWith("/documents") &&
          init?.method === "POST",
      ),
    ).toHaveLength(1);
  });
});
